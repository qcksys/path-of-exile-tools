import { listingCurrencyId, marketObservationRange } from "@poe-tools/market";
import { and, eq, gt, gte, inArray, lte, sql } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { stashGame } from "~/db/helpers/stash-game";
import {
    cachedExchangeValue,
    exchangePricingCache,
} from "~/db/queries/exchange-pricing-cache.server";
import { activeExchangeSeasons } from "~/db/queries/market.queries";
import { tStashCurrencyHourly } from "~/db/schema/stash.currency-hourly";
import {
    comparisonSeasons,
    HOUR,
    RANKING_RULES,
    type RankingBook,
    type RankingSeason,
    rankExchange,
    rankingBook,
    rankingMode,
    replayReturn,
    replayStats,
} from "~/lib/exchange-ranking";
import { marketExchangeItem } from "~/lib/market-exchange.server";
import type { RankingInput, RankingResult } from "~/schemas/exchange-ranking";
import { traceSpan } from "~/services/tracing.server";

function bookLeagues(realm: string, league: string) {
    // Before the first challenge, the same PoE 2 economy was reported under two names.
    if (realm === "poe2" && league.endsWith("Early Access"))
        return [league, league === "Early Access" ? "Standard" : "Hardcore"];
    return [league];
}

async function loadBook(db: TDatabase, realm: string, league: string, at: number) {
    const game = stashGame(realm);
    const table = tStashCurrencyHourly[game];
    const { volumeTradedFirst: a, volumeTradedSecond: b, hour } = table;
    const recent = gte(hour, at - 5 * HOUR);
    const labels = bookLeagues(realm, league);
    const rows = await db
        .select({
            marketId: table.marketId,
            first: sql<number>`sum(if(${recent}, ${a}, 0))`.mapWith(Number),
            second: sql<number>`sum(if(${recent}, ${b}, 0))`.mapWith(Number),
            dayFirst: sql<number>`sum(${a})`.mapWith(Number),
            daySecond: sql<number>`sum(${b})`.mapWith(Number),
            lastFirst: sql<number>`sum(if(${hour} = ${at}, ${a}, 0))`.mapWith(Number),
            lastSecond: sql<number>`sum(if(${hour} = ${at}, ${b}, 0))`.mapWith(Number),
            hours: sql<number>`sum(if(${recent}, 1, 0))`.mapWith(Number),
            latest: sql<number>`max(${hour})`.mapWith(Number),
        })
        .from(table)
        .where(
            and(
                eq(table.realm, realm),
                inArray(table.league, labels),
                gte(hour, at - 23 * HOUR),
                lte(hour, at),
                gt(a, 0),
                gt(b, 0),
            ),
        )
        .groupBy(table.marketId);
    const quotes = game === "poe2" ? ["chaos", "exalted", "annul"] : ["chaos"];
    return rankingBook(
        rows,
        at,
        listingCurrencyId("divine", game)!,
        quotes.map((q) => listingCurrencyId(q, game)!),
    );
}

export function rankingSeasons(source: RankingSeason[]) {
    const seasonal = source.filter((s) => !["Standard", "Hardcore"].includes(s.league));
    return seasonal.map((s) => {
        if (!s.league.endsWith("Early Access")) return s;
        const next = seasonal.filter(
            (p) => p.firstHour > s.firstHour && rankingMode(p.league) === rankingMode(s.league),
        );
        return { ...s, latestHour: Math.min(s.latestHour, ...next.map((p) => p.firstHour - HOUR)) };
    });
}

export async function evaluateRanking(
    input: RankingInput,
    seasons: RankingSeason[],
    latest: number,
    load: (league: string, at: number) => Promise<RankingBook>,
): Promise<RankingResult> {
    const league =
        input.league ||
        seasons.find(
            (s) => rankingMode(s.league) === "softcore" && !s.league.endsWith("Early Access"),
        )?.league ||
        seasons[0]?.league ||
        "";
    const target = seasons.find((s) => s.league === league);
    const empty: RankingResult = {
        league,
        seasons,
        at: null,
        comparisons: [],
        liquid: 0,
        rows: [],
        status: "unavailable",
        settled: false,
        backtests: [],
    };
    if (!target) return empty;
    const at =
        input.hour === undefined ? target.latestHour : target.firstHour + (input.hour - 1) * HOUR;
    if (at > Math.min(latest, target.latestHour) || at < target.firstHour + 23 * HOUR) return empty;
    const hold = Number(input.days) * 24 * HOUR;
    const prior = comparisonSeasons(seasons, target, at, hold);
    const status = input.hour !== undefined ? "replay" : latest - at > 2 * HOUR ? "stale" : "live";
    const result: RankingResult = { ...empty, status, at, comparisons: prior.map((p) => p.league) };
    if (!prior.length) return result;
    const current = await load(league, at);
    result.liquid = [...current.values()].filter(
        (p) => p.volume >= RANKING_RULES.currentVolume,
    ).length;
    const history = await Promise.all(
        prior.map(async (s) => {
            const hour = s.firstHour + (at - target.firstHour);
            const entry = await load(s.league, hour);
            const exit = await load(s.league, hour + hold);
            return { league: s.league, entry, exit };
        }),
    );
    const ranked = rankExchange(current, history);
    result.settled = at + hold + 6 * HOUR <= Math.min(latest, target.latestHour);
    const [entry, exit] =
        result.settled && ranked.length
            ? await Promise.all([load(league, at + 6 * HOUR), load(league, at + hold + 6 * HOUR)])
            : [undefined, undefined];
    const describe = (id: string) => marketExchangeItem(input.realm, id);
    result.rows = ranked.map((row) => {
        const item = describe(row.itemId);
        return {
            ...row,
            lastRate: row.lastRate ?? null,
            name: item?.name ?? row.itemId,
            category: item?.category ?? "other",
            quoteName: describe(row.quote)?.name ?? row.quote,
            actual: entry && exit ? replayReturn(row.itemId, entry, exit) : null,
            buy: entry?.get(row.itemId)?.price ?? null,
            sell: exit?.get(row.itemId)?.price ?? null,
        };
    });
    if (input.backtest === "yes") {
        const age = at - target.firstHour;
        for (const past of seasons) {
            if (
                past.firstHour >= target.firstHour ||
                rankingMode(past.league) !== rankingMode(league) ||
                past.firstHour + age + hold + 6 * HOUR > Math.min(at, past.latestHour)
            )
                continue;
            const replay = await evaluateRanking(
                { ...input, league: past.league, hour: age / HOUR + 1, backtest: "no" },
                seasons,
                at,
                load,
            );
            result.backtests.push({
                league: past.league,
                comparisons: replay.comparisons.length,
                original: replayStats(replay.rows.slice(0, RANKING_RULES.picks)),
                checked: replayStats(
                    replay.rows.filter((r) => r.passed).slice(0, RANKING_RULES.picks),
                ),
                market: replayStats(replay.rows),
            });
        }
    }
    return result;
}

export async function getExchangeRankings(db: TDatabase, input: RankingInput) {
    const latest = marketObservationRange().latestHour;
    const revisions = new Map<string, string>();
    const seasons = rankingSeasons(await activeExchangeSeasons(db, input.realm, latest, revisions));
    const books = new Map<string, Promise<RankingBook>>();
    return evaluateRanking(input, seasons, latest, (league, at) => {
        const key = `${league}/${at}`;
        const book =
            books.get(key) ??
            traceSpan("ranking.book", async (span) => {
                const revision = bookLeagues(input.realm, league)
                    .map((name) => revisions.get(name))
                    .join("|");
                const cache = await exchangePricingCache(db, input.realm, league, at, revision);
                const { value, status } = await cachedExchangeValue(cache, "ranking", async () => [
                    ...(await loadBook(db, input.realm, league, at)),
                ]);
                span.setAttributes({
                    "ranking.cache": status,
                    "ranking.hour": at,
                    "ranking.rows": value.length,
                });
                return new Map(value);
            });
        books.set(key, book);
        return book;
    });
}
