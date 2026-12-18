export const HOUR = 3600;
export const ENTRY_OFFSETS = [-12, -6, 0, 6] as const;
export const RANKING_RULES = {
    comparisons: 3,
    currentVolume: 100,
    priorVolume: 10,
    activeHours: 3,
    priceFactor: 2,
    cost: 0.03,
    picks: 5,
} as const;

export interface RankingSeason {
    league: string;
    firstHour: number;
    latestHour: number;
}

export function rankingMode(league: string) {
    return /^(?:Hardcore|HC)\b|\b(?:Hardcore|HC)$/i.test(league) ? "hardcore" : "softcore";
}

export async function comparisonSeasons(
    seasons: RankingSeason[],
    target: RankingSeason,
    at: number,
    hold: number,
    load: (league: string, at: number) => Promise<RankingBook>,
) {
    const age = at - target.firstHour;
    const candidates = seasons
        .filter(
            (s) =>
                s.firstHour < target.firstHour &&
                rankingMode(s.league) === rankingMode(target.league) &&
                s.firstHour + age + hold <= Math.min(at, s.latestHour),
        )
        .sort((a, b) => b.firstHour - a.firstHour || a.league.localeCompare(b.league));
    const history: (Comparison & { season: RankingSeason })[] = [];
    const { comparisons, priorVolume } = RANKING_RULES;
    // A league may keep publishing empty snapshots after trading ends. Test coverage
    // across the whole market before considering any individual item's performance.
    while (candidates.length && history.length < comparisons) {
        const batch = candidates.splice(0, comparisons - history.length);
        const windows = await Promise.all(
            batch.map(async (season) => {
                const hour = season.firstHour + age;
                const entry = await load(season.league, hour);
                const exit = await load(season.league, hour + hold);
                return { season, league: season.league, entry, exit };
            }),
        );
        for (const window of windows) {
            for (const [item, start] of window.entry) {
                const end = window.exit.get(item);
                if (!end || Math.min(start.volume, end.volume) < priorVolume) continue;
                history.push(window);
                break;
            }
        }
    }
    return history;
}

export interface RankingPair {
    marketId: string;
    first: number;
    second: number;
    dayFirst: number;
    daySecond: number;
    lastFirst?: number;
    lastSecond?: number;
    hours: number;
    latest: number;
}

export interface RankingPrice {
    price: number;
    volume: number;
    quote: string;
    rate: number;
    lastRate?: number | null;
}

export type RankingBook = Map<string, RankingPrice>;

// Six-hour volume-weighted prices. Convert both sides of each pair using the
// same window. Choose one liquid route per item to avoid summing duplicate legs.
export function rankingBook(
    rows: RankingPair[],
    at: number,
    divine: string,
    currencies: string[],
): RankingBook {
    const pairs = rows
        .filter(
            (p) =>
                p.first > 0 &&
                p.second > 0 &&
                p.hours >= RANKING_RULES.activeHours &&
                p.latest <= at &&
                p.latest >= at - HOUR,
        )
        .map((p) => {
            const [a, b] = p.marketId.split("|");
            return { ...p, a: a!, b: b! };
        });
    const direct = new Map<string, number>([[divine, 1]]);
    for (const p of pairs) {
        if (p.a === divine && currencies.includes(p.b) && p.dayFirst >= RANKING_RULES.priorVolume)
            direct.set(p.b, p.first / p.second);
        if (p.b === divine && currencies.includes(p.a) && p.daySecond >= RANKING_RULES.priorVolume)
            direct.set(p.a, p.second / p.first);
    }
    const book: RankingBook = new Map();
    function offer(
        item: string,
        quote: string,
        units: number,
        paid: number,
        daily: number,
        lastRate: number | null,
    ) {
        const conversion = direct.get(quote);
        if (item === divine || !conversion || daily <= 0) return;
        const volume = daily * conversion;
        const prior = book.get(item);
        if (prior && (prior.volume > volume || (prior.volume === volume && prior.quote <= quote)))
            return;
        const rate = paid / units;
        book.set(item, { price: rate * conversion, volume, quote, rate, lastRate });
    }
    for (const p of pairs) {
        const last =
            p.latest === at && p.lastFirst && p.lastSecond ? p.lastSecond / p.lastFirst : null;
        offer(p.a, p.b, p.first, p.second, p.daySecond, last);
        offer(p.b, p.a, p.second, p.first, p.dayFirst, last ? 1 / last : null);
    }
    return book;
}

export function rankingHours(start: number, end: number) {
    const hours = [];
    const step = Math.ceil((end - start) / 240);
    for (let i = start; i < end; i += step) hours.push(i);
    return [...hours, end];
}

export function rankingLine(
    rows: { hour: number; marketId: string; a: number | null; b: number | null }[],
    times: number[],
    itemId: string,
    divine: string,
    currencies: string[],
    minimumVolume = 0,
) {
    const history = Map.groupBy(rows, (r) => r.hour);
    return times.map((at) => {
        const pairs = new Map<string, RankingPair>();
        for (let t = at - 23 * HOUR; t <= at; t += HOUR) {
            for (const { marketId, a, b } of history.get(t) ?? []) {
                if (!a || !b) continue;
                const p: RankingPair = pairs.get(marketId) ?? {
                    marketId,
                    first: 0,
                    second: 0,
                    dayFirst: 0,
                    daySecond: 0,
                    hours: 0,
                    latest: t,
                };
                p.dayFirst += a;
                p.daySecond += b;
                if (t >= at - 5 * HOUR) {
                    p.first += a;
                    p.second += b;
                    p.hours++;
                    p.latest = t;
                }
                pairs.set(marketId, p);
            }
        }
        const point = rankingBook([...pairs.values()], at, divine, currencies).get(itemId);
        return point && point.volume >= minimumVolume ? point.price : null;
    });
}

export function entryTiming(samples: { league: string; net: (number | null)[] }[]) {
    const priced = samples.flatMap((s) => s.net.filter((v) => v !== null));
    const complete = priced.length === ENTRY_OFFSETS.length * RANKING_RULES.comparisons;
    return {
        samples,
        priced: priced.length,
        wins: priced.filter((v) => v > 0).length,
        worst: complete ? Math.min(...priced) : null,
    };
}

export interface Comparison {
    league: string;
    entry: RankingBook;
    exit: RankingBook;
}

function median(values: number[]) {
    const sorted = values.toSorted((a, b) => a - b);
    return (
        (sorted[Math.floor(sorted.length / 2)]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2
    );
}

export function rankExchange(current: RankingBook, history: Comparison[]) {
    if (!history.length) return [];
    const rules = RANKING_RULES;
    const rows = [];
    for (const [itemId, now] of current) {
        if (now.volume < rules.currentVolume) continue;
        const samples = [];
        for (const { league, entry, exit } of history) {
            const start = entry.get(itemId);
            const end = exit.get(itemId);
            if (!start || !end || Math.min(start.volume, end.volume) < rules.priorVolume) break;
            samples.push({
                league,
                entry: start.price,
                exit: end.price,
                change: end.price / start.price - 1,
            });
        }
        if (samples.length !== history.length) continue;
        const returns = samples.map((s) => s.change);
        const worst = Math.min(...returns);
        const relative = now.price / median(samples.map((s) => s.entry));
        const checks = {
            history: samples.length === rules.comparisons,
            price: relative >= 1 / rules.priceFactor && relative <= rules.priceFactor,
            margin: afterCost(worst) > 0,
        };
        rows.push({
            itemId,
            ...now,
            samples,
            worst,
            median: median(returns),
            relative,
            checks,
            passed: checks.history && checks.price && checks.margin,
        });
    }
    return rows.sort(compareRanking);
}

type Ranked = { worst: number; median: number; volume: number; itemId: string };
export function compareRanking(a: Ranked, b: Ranked) {
    return (
        b.worst - a.worst ||
        b.median - a.median ||
        b.volume - a.volume ||
        a.itemId.localeCompare(b.itemId)
    );
}

export function replayReturn(itemId: string, entry: RankingBook, exit: RankingBook) {
    const buy = entry.get(itemId)?.price;
    const sell = exit.get(itemId)?.price;
    if (!buy || !sell) return null;
    return sell / buy - 1;
}

export function afterCost(gross: number) {
    return (1 + gross) * (1 - RANKING_RULES.cost) - 1;
}

export function replayStats(rows: { actual: number | null }[]) {
    const returns = rows.flatMap((r) => (r.actual === null ? [] : [afterCost(r.actual)]));
    return {
        selected: rows.length,
        priced: returns.length,
        wins: returns.filter((x) => x > 0).length,
        net: returns.length ? returns.reduce((a, b) => a + b, 0) / returns.length : null,
    };
}
