import { listingCurrencyId, marketObservationRange } from "@poe-tools/market";
import { and, between, eq, gt, gte, inArray, lte, or, sql } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { stashGame } from "~/db/helpers/stash-game";
import {
    cachedExchangeValue,
    exchangePricingCache,
} from "~/db/queries/exchange-pricing-cache.server";
import { activeExchangeSeasons } from "~/db/queries/market.queries";
import { tStashCurrencyHourly } from "~/db/schema/stash.currency-hourly";
import {
    afterCost,
    compareRanking,
    comparisonSeasons,
    ENTRY_OFFSETS,
    entryTiming,
    HOUR,
    RANKING_RULES,
    type RankingBook,
    type RankingSeason,
    rankExchange,
    rankingBook,
    rankingHours,
    rankingLine,
    rankingMode,
    replayReturn,
    replayStats,
} from "~/lib/exchange-ranking";
import { marketExchangeItem } from "~/lib/market-exchange.server";
import type {
    RankingChartInput,
    RankingChartResult,
    RankingInput,
    RankingResult,
} from "~/schemas/exchange-ranking";

import { traceSpan } from "~/services/tracing.server";

function pricing(realm: string, league: string) {
    const game = stashGame(realm);
    const labels = [league];
    if (game === "poe2" && league.endsWith("Early Access"))
        labels.push(league === "Early Access" ? "Standard" : "Hardcore");
    const quotes = game === "poe2" ? ["chaos", "exalted", "annul"] : ["chaos"];
    return {
        labels,
        divine: listingCurrencyId("divine", game)!,
        currencies: quotes.map((q) => listingCurrencyId(q, game)!),
    };
}

async function loadBook(db: TDatabase, realm: string, league: string, at: number) {
    const game = stashGame(realm);
    const table = tStashCurrencyHourly[game];
    const { volumeTradedFirst: a, volumeTradedSecond: b, hour } = table;
    const recent = gte(hour, at - 5 * HOUR);
    const { labels, divine, currencies } = pricing(realm, league);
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
    return rankingBook(rows, at, divine, currencies);
}

export async function getExchangeRankingChart(
    db: TDatabase,
    input: RankingChartInput,
): Promise<RankingChartResult> {
    const { realm, league, itemId, hour, endHour } = input;
    const latest = marketObservationRange().latestHour;
    const seasons = rankingSeasons(await activeExchangeSeasons(db, realm, latest));
    const target = seasons.find((s) => s.league === league);
    if (!target || target.firstHour + (hour - 1) * HOUR > Math.min(latest, target.latestHour))
        return { hours: [], series: [] };
    const at = target.firstHour + (hour - 1) * HOUR;
    const prior = comparisonSeasons(seasons, target, at, (endHour - hour) * HOUR);
    const hours = rankingHours(hour, endHour);
    const table = tStashCurrencyHourly[stashGame(realm)];
    const series = [];
    for (const s of [target, ...prior]) {
        const { labels, divine, currencies } = pricing(realm, s.league);
        const ids = new Set<string>();
        for (const other of [divine, ...currencies])
            for (const id of [itemId, divine]) {
                if (id === other) continue;
                ids.add(`${id}|${other}`);
                ids.add(`${other}|${id}`);
            }
        const times = hours.map((h) => s.firstHour + (h - 1) * HOUR);
        const until = Math.min(s.latestHour, s === target ? latest : at);
        const prices: (number | null)[] = [];
        // Bound each query even when the requested range spans an entire season.
        for (let i = 0; i < times.length; ) {
            const first = times[i]!;
            if (first > until) {
                prices.push(...times.slice(i).map(() => null));
                break;
            }
            let j = i + 1;
            while (j < times.length && times[j]! <= Math.min(until, first + 720 * HOUR)) j++;
            const rows = await db
                .select({
                    hour: table.hour,
                    marketId: table.marketId,
                    a: table.volumeTradedFirst,
                    b: table.volumeTradedSecond,
                })
                .from(table)
                .where(
                    and(
                        eq(table.realm, realm),
                        inArray(table.league, labels),
                        inArray(table.marketId, [...ids]),
                        gte(table.hour, first - 23 * HOUR),
                        lte(table.hour, times[j - 1]!),
                        gt(table.volumeTradedFirst, 0),
                        gt(table.volumeTradedSecond, 0),
                    ),
                );
            prices.push(...rankingLine(rows, times.slice(i, j), itemId, divine, currencies));
            i = j;
        }
        series.push({ league: s.league, prices });
    }
    return { hours, series };
}

type TimingLoader = (
    season: RankingSeason,
    entry: number,
    hold: number,
    cutoff: number,
    items: string[],
) => Promise<Map<string, (number | null)[]>>;

function directTimingLoader(db: TDatabase, realm: string): TimingLoader {
    const table = tStashCurrencyHourly[stashGame(realm)];
    return async (season, entry, hold, cutoff, items) => {
        const { divine, labels } = pricing(realm, season.league);
        const until = Math.min(cutoff, season.latestHour);
        const starts = ENTRY_OFFSETS.map((offset) => entry + offset * HOUR);
        const times = [...starts, ...starts.map((t) => t + hold)];
        // Only two narrow windows are needed even for multi-week holds.
        const window = (at: number) =>
            between(
                table.hour,
                Math.max(season.firstHour, at + (ENTRY_OFFSETS[0] - 23) * HOUR),
                Math.min(until, at + ENTRY_OFFSETS.at(-1)! * HOUR),
            );
        const net = new Map<string, (number | null)[]>();
        for (let i = 0; i < items.length; i += 64) {
            const batch = items.slice(i, i + 64);
            const ids = batch.flatMap((id) => [`${id}|${divine}`, `${divine}|${id}`]);
            const rows = await db
                .select({
                    hour: table.hour,
                    marketId: table.marketId,
                    a: table.volumeTradedFirst,
                    b: table.volumeTradedSecond,
                })
                .from(table)
                .where(
                    and(
                        eq(table.realm, realm),
                        inArray(table.league, labels),
                        inArray(table.marketId, ids),
                        or(window(entry), window(entry + hold)),
                        gt(table.volumeTradedFirst, 0),
                        gt(table.volumeTradedSecond, 0),
                    ),
                );
            const byItem = Map.groupBy(rows, (r) => {
                const [a, b] = r.marketId.split("|");
                return a === divine ? b : a;
            });
            for (const id of batch) {
                const prices = rankingLine(
                    byItem.get(id) ?? [],
                    times,
                    id,
                    divine,
                    [],
                    RANKING_RULES.priorVolume,
                );
                net.set(
                    id,
                    starts.map((start, j) => {
                        const a = prices[j],
                            b = prices[j + starts.length];
                        if (!a || !b || start + hold > until || start < season.firstHour + 5 * HOUR)
                            return null;
                        return afterCost(b / a - 1);
                    }),
                );
            }
        }
        return net;
    };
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
    timingLoader?: TimingLoader,
): Promise<RankingResult> {
    const league =
        input.league ||
        seasons.find(
            (s) => rankingMode(s.league) === "softcore" && !s.league.endsWith("Early Access"),
        )?.league ||
        seasons[0]?.league ||
        "";
    const hold =
        (input.endHour !== undefined && input.hour !== undefined
            ? input.endHour - input.hour
            : Number(input.days) * 24) * HOUR;
    const timing = input.timing === "yes" || (input.timing === undefined && hold === 168 * HOUR);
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
        ...(timing && { timingOffsets: [...ENTRY_OFFSETS] }),
    };
    if (!target) return empty;
    const at =
        input.hour === undefined ? target.latestHour : target.firstHour + (input.hour - 1) * HOUR;
    if (at > Math.min(latest, target.latestHour) || at < target.firstHour + 23 * HOUR) return empty;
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
    const candidates = result.rows.filter((r) => r.passed);
    if (timing && candidates.length) {
        if (!timingLoader) throw new Error("Entry timing requires direct exchange history");
        const items = candidates.map((r) => r.itemId);
        const checks = await Promise.all(
            prior.map(async (season) => ({
                league: season.league,
                values: await timingLoader(
                    season,
                    season.firstHour + (at - target.firstHour),
                    hold,
                    at,
                    items,
                ),
            })),
        );
        for (const row of candidates) {
            row.timing = entryTiming(
                checks.map(({ league, values }) => ({
                    league,
                    net: values.get(row.itemId) ?? ENTRY_OFFSETS.map(() => null),
                })),
            );
            row.checks.timing = row.timing.worst !== null && row.timing.worst > 0;
            row.passed = row.checks.timing;
        }
        result.rows.sort((a, b) => (b.timing?.worst ?? -1) - (a.timing?.worst ?? -1));
    }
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
                timingLoader,
            );
            result.backtests.push({
                league: past.league,
                comparisons: replay.comparisons.length,
                original: replayStats(
                    replay.rows.toSorted(compareRanking).slice(0, RANKING_RULES.picks),
                ),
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
    return evaluateRanking(
        input,
        seasons,
        latest,
        (league, at) => {
            const key = `${league}/${at}`;
            const book =
                books.get(key) ??
                traceSpan("ranking.book", async (span) => {
                    const revision = pricing(input.realm, league)
                        .labels.map((name) => revisions.get(name))
                        .join("|");
                    const cache = await exchangePricingCache(db, input.realm, league, at, revision);
                    const { value, status } = await cachedExchangeValue(
                        cache,
                        "ranking",
                        async () => [...(await loadBook(db, input.realm, league, at))],
                    );
                    span.setAttributes({
                        "ranking.cache": status,
                        "ranking.hour": at,
                        "ranking.rows": value.length,
                    });
                    return new Map(value);
                });
            books.set(key, book);
            return book;
        },
        directTimingLoader(db, input.realm),
    );
}
