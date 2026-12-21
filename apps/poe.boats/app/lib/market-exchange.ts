import {
    type ExchangeSnapshot,
    exchangeCurrencyId,
    listingCurrencyId,
    quoteExchangeSnapshot,
    quoteExchangeWindow,
} from "@poe-tools/market";
import type { MarketExchangeCategory } from "~/lib/market-categories";
import {
    MARKET_PRICE_HOURS,
    MARKET_TREND_HOURS,
    type MarketPriceTrend,
    marketPriceTrend,
} from "~/lib/market-price-change";
import { MARKET_PRICE_CURRENCIES, type MarketPriceRates } from "~/lib/market-price-currencies";

export const DIVINE = exchangeCurrencyId("divine")!;
const DAY = 86400;

type Game = "poe1" | "poe2";

/** Days of exchange trades behind the list's trend, volume, most traded pair and stale prices. */
export const MARKET_EXCHANGE_DAYS = 7;

/** The currency exchange prices are given in, in both games. Every item is priced through it. */
export const MARKET_EXCHANGE_UNIT = "divine" as const;

/** The exchange item IDs of a game's price currencies. */
export function marketPriceCurrencyIds(realm: string) {
    const game = realm === "poe2" ? "poe2" : "poe1";
    return MARKET_PRICE_CURRENCIES[game].map((currency) => listingCurrencyId(currency, game)!);
}

/** Each price currency per exchange unit, from exchange rows priced in that unit. */
export function marketExchangePriceRates(
    rows: Pick<MarketExchangeRow, "itemId" | "price">[],
    realm: string,
): MarketPriceRates {
    const game = realm === "poe2" ? "poe2" : "poe1";
    return Object.fromEntries(
        MARKET_PRICE_CURRENCIES[game].flatMap((currency) => {
            const id = listingCurrencyId(currency, game);
            if (id === DIVINE) return [[currency, 1]];
            const price = rows.find((row) => row.itemId === id)?.price;
            return price ? [[currency, 1 / price]] : [];
        }),
    );
}

/** A `stash_currency_daily` row: units of each side traded in the day's hours where both traded. */
export type MarketExchangeDaily = {
    marketId: string;
    day: number;
    firstVolume: number;
    secondVolume: number;
    tradedHours: number;
    latestHour: number | null;
};

type Describe = (itemId: string) => { name: string; category: MarketExchangeCategory } | undefined;
type Quote = (itemId: string, quoteId: string) => number | undefined;
type AnchorRate = { price: number; via: string };
type IsLowVolume = (itemId: string, otherId: string) => boolean;

/** Compare the same item's units across markets, never units of different currencies. */
export const MARKET_EXCHANGE_LOW_VOLUME_SHARE = 0.1;

const CORE = { poe1: marketPriceCurrencyIds("pc"), poe2: marketPriceCurrencyIds("poe2") };

function liquidity(game: Game) {
    const core = CORE[game];
    const items = new Map<string, Map<string, { hours: number; units: number }>>();
    function record(item: string, quote: string, units: number, hours: number) {
        if (!core.includes(quote) || !units) return;
        const pairs = items.get(item) ?? new Map<string, { hours: number; units: number }>();
        const pair = pairs.get(quote) ?? { hours: 0, units: 0 };
        pair.hours += hours;
        pair.units += units;
        pairs.set(quote, pair);
        items.set(item, pairs);
    }
    function finish(): IsLowVolume {
        const thin = new Set<string>();
        for (const [item, pairs] of items) {
            if (pairs.size < 2) continue;
            const volumes = [...pairs.values()];
            const minHours =
                Math.max(...volumes.map((v) => v.hours)) * MARKET_EXCHANGE_LOW_VOLUME_SHARE;
            const minUnits =
                Math.max(...volumes.filter((v) => v.hours >= minHours).map((v) => v.units)) *
                MARKET_EXCHANGE_LOW_VOLUME_SHARE;
            for (const [id, v] of pairs) {
                if (v.hours < minHours || v.units < minUnits) thin.add(`${item}|${id}`);
            }
        }
        return (item, quote) => thin.has(`${item}|${quote}`);
    }
    return { record, finish };
}

/** The day's markets with trades, one per pair: a pair stored under both orders keeps its first ID. */
function tradedDays(daily: MarketExchangeDaily[]) {
    const days = new Map<number, Map<string, MarketExchangeDaily>>();
    for (const row of daily.toSorted((a, b) => (a.marketId < b.marketId ? -1 : 1))) {
        const ids = row.marketId.split("|");
        if (ids.length !== 2 || !(row.firstVolume > 0) || !(row.secondVolume > 0)) continue;
        const pairs = days.get(row.day) ?? new Map<string, MarketExchangeDaily>();
        const key = ids.toSorted().join("|");
        if (!pairs.has(key)) pairs.set(key, row);
        days.set(row.day, pairs);
    }
    return days;
}

/** Units of `itemId` traded in a daily row, and of the other side. */
function dailyVolumes(row: MarketExchangeDaily, itemId: string) {
    const [first] = row.marketId.split("|");
    return first === itemId
        ? { item: row.firstVolume, other: row.secondVolume }
        : { item: row.secondVolume, other: row.firstVolume };
}

function dailyQuote(pairs: Map<string, MarketExchangeDaily>): Quote {
    return (itemId, quoteId) => {
        const row = pairs.get([itemId, quoteId].sort().join("|"));
        if (!row) return undefined;
        const { item, other } = dailyVolumes(row, itemId);
        return other / item;
    };
}

/**
 * Divine Orbs per unit of each item. Each candidate must have an observed core pair and a
 * conversion in this same period.
 */
function anchorRates(
    pairs: ReadonlyMap<string, unknown>,
    quote: Quote,
    game: Game,
    isLowVolume: IsLowVolume,
    requested?: string[],
) {
    const rates = new Map<string, AnchorRate>();
    const core = CORE[game];
    const direct = new Map<string, number>([[DIVINE, 1]]);
    for (const id of core) {
        if (id === DIVINE) continue;
        const value = quote(id, DIVINE);
        if (value && !isLowVolume(id, DIVINE)) direct.set(id, value);
    }
    function cheapest(item: string, conversions: ReadonlyMap<string, number>) {
        for (const [via, conversion] of conversions) {
            if (item === via || isLowVolume(item, via)) continue;
            const rate = quote(item, via);
            if (!rate) continue;
            const price = rate * conversion;
            if (price < (rates.get(item)?.price ?? Infinity)) rates.set(item, { price, via });
        }
    }
    // Freeze core values before pricing other items so the displayed conversion and pair costs agree.
    const conversions = new Map<string, number>([[DIVINE, 1]]);
    for (const id of core) {
        if (id === DIVINE) continue;
        // The second price currency reads its own Divine Orb pair, the main market between the
        // two, rather than a cheaper route through another currency.
        const reference = id === core[1] ? direct.get(id) : undefined;
        if (reference) rates.set(id, { price: reference, via: DIVINE });
        else cheapest(id, direct);
        // Every item priced through a core currency needs its rate, so one left without a
        // qualifying route keeps its own Divine Orb pair even when that is low volume.
        const fallback = rates.has(id) ? undefined : quote(id, DIVINE);
        if (fallback) rates.set(id, { price: fallback, via: DIVINE });
        const rate = rates.get(id);
        if (rate) conversions.set(id, rate.price);
    }
    const items = requested ?? new Set([...pairs.keys()].flatMap((key) => key.split("|")));
    for (const item of items) if (!core.includes(item)) cheapest(item, conversions);
    return rates;
}

/**
 * Anchor rates from one hour's snapshots, where both orders of a pair must agree, and the items
 * of every pair in which both sides traded.
 */
function hourRates(
    snapshots: ExchangeSnapshot[],
    hour: number,
    game: Game,
    isLowVolume: IsLowVolume,
    requested?: string[],
) {
    const pairs = new Map<string, ExchangeSnapshot[]>();
    const traded = new Set<string>();
    for (const snapshot of snapshots) {
        const ids = snapshot.marketId.split("|");
        if (ids.length !== 2) continue;
        const key = ids.toSorted().join("|");
        pairs.set(key, [...(pairs.get(key) ?? []), snapshot]);
        if (ids.every((id) => snapshot.volumeTraded?.[id])) for (const id of ids) traded.add(id);
    }
    const full = (itemId: string, quoteId: string) => {
        const rows = pairs.get([itemId, quoteId].sort().join("|"));
        if (rows?.length === 1 && rows[0]!.hour === Math.floor(hour / 3600) * 3600)
            return quoteExchangeSnapshot(rows[0]!, itemId, quoteId);
        return rows?.[0]
            ? quoteExchangeWindow(
                  rows,
                  { realm: rows[0].realm, league: rows[0].league, itemId, quoteId },
                  hour,
              )
            : null;
    };
    const quote: Quote = (itemId, quoteId) => full(itemId, quoteId)?.amount;
    const thin = hourlyLiquidity(snapshots, game, isLowVolume);
    return {
        rates: anchorRates(
            pairs,
            quote,
            game,
            (a, b) => thin(a, b) || isLowVolume(a, b),
            requested,
        ),
        thin,
        pairKeys: pairs.keys(),
        quote,
        full,
        traded,
    };
}

/** Each day's anchor rates from that day's volume-weighted pair prices. */
function exchangeDailyRates(
    days: Map<number, Map<string, MarketExchangeDaily>>,
    game: Game,
    isLowVolume: IsLowVolume,
    requested?: string[],
) {
    const result = new Map<number, Map<string, AnchorRate>>();
    for (const [day, pairs] of days)
        result.set(day, anchorRates(pairs, dailyQuote(pairs), game, isLowVolume, requested));
    return result;
}

function dailyLiquidity(days: ReturnType<typeof tradedDays>, game: Game) {
    const stats = liquidity(game);
    for (const pairs of days.values())
        for (const row of pairs.values()) {
            const [a, b] = row.marketId.split("|");
            stats.record(a!, b!, row.firstVolume, row.tradedHours);
            stats.record(b!, a!, row.secondVolume, row.tradedHours);
        }
    return stats.finish();
}

function hourlyLiquidity(snapshots: ExchangeSnapshot[], game: Game, exclude?: IsLowVolume) {
    const stats = liquidity(game);
    const seen = new Set<string>();
    for (const row of snapshots) {
        const ids = row.marketId.split("|");
        if (ids.length !== 2 || !ids.every((id) => row.volumeTraded?.[id])) continue;
        const [a, b] = ids.sort();
        const key = `${row.hour}|${a}|${b}`;
        if (seen.has(key)) continue;
        seen.add(key);
        if (!exclude?.(a!, b!)) stats.record(a!, b!, row.volumeTraded![a!]!, 1);
        if (!exclude?.(b!, a!)) stats.record(b!, a!, row.volumeTraded![b!]!, 1);
    }
    return stats.finish();
}

/** Hours of exchange volume and prices the list charts, with MARKET_EXCHANGE_DAYS days. */
export const MARKET_EXCHANGE_RECENT_HOURS = MARKET_PRICE_HOURS;

export type MarketExchangeRecentVolume = { hourly: number[]; daily: number[] };

/** No units traded in any of the charted hours or days. */
export function marketExchangeNoRecentVolume(): MarketExchangeRecentVolume {
    return {
        hourly: Array<number>(MARKET_EXCHANGE_RECENT_HOURS).fill(0),
        daily: Array<number>(MARKET_EXCHANGE_DAYS).fill(0),
    };
}

/**
 * Units of each of `itemIds` traded in each of the 24 hours to `latestHour` (from `hourly`
 * snapshots) and on each of the last MARKET_EXCHANGE_DAYS UTC days (from `daily` totals),
 * oldest first, over every market the item trades on.
 */
export function marketExchangeRecentVolume(
    hourly: Pick<ExchangeSnapshot, "marketId" | "hour" | "volumeTraded">[],
    daily: MarketExchangeDaily[],
    latestHour: number,
    itemIds: Iterable<string>,
) {
    const firstHour = latestHour - (MARKET_EXCHANGE_RECENT_HOURS - 1) * 3600;
    const firstDay = Math.floor(latestHour / DAY) * DAY - (MARKET_EXCHANGE_DAYS - 1) * DAY;
    const volumes = new Map<string, MarketExchangeRecentVolume>(
        [...itemIds].map((id) => [id, marketExchangeNoRecentVolume()]),
    );
    for (const snapshot of hourly) {
        if (snapshot.hour < firstHour || snapshot.hour > latestHour) continue;
        for (const id of snapshot.marketId.split("|")) {
            const volume = volumes.get(id);
            if (volume)
                volume.hourly[(snapshot.hour - firstHour) / 3600]! +=
                    snapshot.volumeTraded?.[id] ?? 0;
        }
    }
    for (const row of daily) {
        if (row.day < firstDay || row.day > latestHour) continue;
        for (const id of row.marketId.split("|")) {
            const volume = volumes.get(id);
            if (volume) volume.daily[(row.day - firstDay) / DAY]! += dailyVolumes(row, id).item;
        }
    }
    return volumes;
}

export type MarketExchangeRow = {
    itemId: string;
    name: string;
    category: MarketExchangeCategory;
    /**
     * Units of the exchange unit per unit from the latest hour's trades, or else from the newest
     * of the last MARKET_EXCHANGE_DAYS days that traded; null without a usable path.
     */
    price: number | null;
    /** The item the price was converted through; the exchange unit for a direct pair. */
    via: { itemId: string; name: string } | null;
    /** The newest hour the price reflects, or without a price the item's newest traded hour. */
    hour: number | null;
    /** The price comes from the latest hour's trades. */
    current: boolean;
    /** Value traded per hour, in the exchange unit, over the last MARKET_EXCHANGE_DAYS days. */
    volume: number | null;
    /** Price on each of the last MARKET_EXCHANGE_DAYS days, oldest first. */
    history: (number | null)[];
    /** Change from the first to the last priced day in `history`, as a fraction. */
    change: number | null;
    /** Price in each of the MARKET_EXCHANGE_RECENT_HOURS hours to the latest, oldest first. */
    hourly: (number | null)[];
    sixHourly: (number | null)[];
    /**
     * The same prices and changes in the game's second price currency, converted at each hour's or
     * day's rate. The item a detail page requests has all of the game's other price currencies.
     */
    currencyTrends: Record<string, MarketPriceTrend>;
    /** Change from the first to the last priced hour in `hourly`, as a fraction. */
    change24h: number | null;
    /** Change across the twelve six-hour closes. */
    change3d: number | null;
    /** The pair with the most units of this item traded in the period, at its newest rate. */
    pair: { quoteId: string; name: string; rate: number } | null;
};

/** An exchange row of a market list, with the units of the item traded recently. */
export type MarketExchangeListRow = MarketExchangeRow & {
    recentVolume: MarketExchangeRecentVolume;
};

/**
 * One row per `listed` item and per item traded in the latest hour, priced in Divine Orbs.
 * `snapshots` are the latest hour's markets plus the preceding hours needed for the 72-hour trend.
 * `daily` holds the last MARKET_EXCHANGE_DAYS days of daily totals.
 * Items without trades get a row without a price. Volumes average over the hours since the
 * window's first day, or since `leagueStart` (the league's first exchange hour) when that is later.
 * Pairs low volume for an item over `daily` do not price it, in any hour or on any day.
 * Detail pages request only the listed rows while retaining all pairs needed for conversion.
 */
export function marketExchangeRows(
    snapshots: ExchangeSnapshot[],
    daily: MarketExchangeDaily[],
    latestHour: number,
    describe: Describe,
    listed: string[] = [],
    leagueStart = 0,
    game: Game = "poe1",
    output: "listed" | "listed-and-traded" = "listed-and-traded",
    detailId?: string,
): MarketExchangeRow[] {
    const [, ...currencies] = MARKET_PRICE_CURRENCIES[game];
    const days = tradedDays(daily);
    const isLowVolume = dailyLiquidity(days, game);
    const byHour = Map.groupBy(snapshots, (snapshot) => snapshot.hour);
    const requested = output === "listed" ? [...new Set([...listed, ...CORE[game]])] : undefined;
    const recentHours = Array.from(
        { length: MARKET_TREND_HOURS },
        (_, index) => latestHour - (MARKET_TREND_HOURS - 1 - index) * 3600,
    ).map((hour) => hourRates(byHour.get(hour) ?? [], hour, game, isLowVolume, requested));
    const current = recentHours.at(-1)!;
    const dayRates = exchangeDailyRates(days, game, isLowVolume, requested);
    const lastDay = Math.floor(latestHour / DAY) * DAY;
    const window = Array.from(
        { length: MARKET_EXCHANGE_DAYS },
        (_, index) => lastDay - (MARKET_EXCHANGE_DAYS - 1 - index) * DAY,
    );
    const hours = (latestHour - Math.max(window[0]!, leagueStart)) / 3600 + 1;
    const itemIds = output === "listed" ? listed : [...listed, ...current.traded];
    const items = new Map<
        string,
        { units: number; pairs: Map<string, { quoteId: string; units: number }> }
    >(itemIds.map((id) => [id, { units: 0, pairs: new Map() }]));
    for (const pairs of days.values())
        for (const [key, row] of pairs)
            for (const itemId of key.split("|")) {
                const item = items.get(itemId);
                if (!item) continue;
                const units = dailyVolumes(row, itemId).item;
                const quoteId = key.split("|").find((id) => id !== itemId)!;
                const pair = item.pairs.get(key) ?? { quoteId, units: 0 };
                pair.units += units;
                item.units += units;
                item.pairs.set(key, pair);
            }
    return [...items].flatMap(([itemId, { units, pairs }]) => {
        const item = describe(itemId);
        if (!item) return [];
        const history = window.map((day) =>
            itemId === DIVINE && days.has(day)
                ? 1
                : (dayRates.get(day)?.get(itemId)?.price ?? null),
        );
        const fresh =
            itemId === DIVINE
                ? current.traded.has(DIVINE)
                    ? { price: 1, via: DIVINE }
                    : undefined
                : current.rates.get(itemId);
        const staleDay = window.findLast((_, index) => history[index] !== null);
        const stale =
            staleDay === undefined
                ? undefined
                : itemId === DIVINE
                  ? { price: 1, via: DIVINE }
                  : dayRates.get(staleDay)!.get(itemId)!;
        const price = fresh ?? stale ?? null;
        const hourly = recentHours.map(({ rates, traded }) =>
            itemId === DIVINE
                ? traded.has(DIVINE)
                    ? 1
                    : null
                : (rates.get(itemId)?.price ?? null),
        );
        const trend = marketPriceTrend(hourly, history);
        const trendIn = (currency: string) => {
            const id = listingCurrencyId(currency, game)!;
            const convert = (price: number | null, rates: Map<string, AnchorRate> | undefined) => {
                const rate = rates?.get(id)?.price;
                return price !== null && rate ? price / rate : null;
            };
            return marketPriceTrend(
                hourly.map((price, i) => convert(price, recentHours[i]!.rates)),
                history.map((price, i) => convert(price, dayRates.get(window[i]!))),
            );
        };
        const currencyTrends = Object.fromEntries(
            (itemId === detailId ? currencies : currencies.slice(0, 1)).map((currency) => [
                currency,
                trendIn(currency),
            ]),
        );
        const top = [...pairs.values()].sort((a, b) => b.units - a.units)[0];
        const topRate = top && pairRate(itemId, top.quoteId, current.quote, days, window);
        const quoteName = top && describe(top.quoteId)?.name;
        return [
            {
                itemId,
                ...item,
                price: price?.price ?? null,
                via: price
                    ? { itemId: price.via, name: describe(price.via)?.name ?? price.via }
                    : null,
                hour:
                    fresh || (!stale && current.traded.has(itemId))
                        ? latestHour
                        : latestTraded(days, itemId, stale ? [staleDay!] : window.toReversed()),
                current: Boolean(fresh),
                volume: price && hours > 0 ? (units * price.price) / hours : null,
                history,
                change: trend.change7d,
                hourly: trend.hourly,
                sixHourly: trend.sixHourly,
                currencyTrends,
                change24h: trend.change24h,
                change3d: trend.change3d,
                pair:
                    top && topRate && quoteName
                        ? { quoteId: top.quoteId, name: quoteName, rate: topRate }
                        : null,
            },
        ];
    });
}

/**
 * Divine Orbs per unit of each of `itemIds` over the MARKET_EXCHANGE_RECENT_HOURS hours to
 * `latestHour`, so one hour's outlying trades cannot set the price alone. Each pair's units are
 * summed with the latest hour counting MARKET_EXCHANGE_RECENT_HOURS times and each earlier hour
 * once less, which makes the rate a volume-weighted harmonic mean of the hourly rates that favours
 * recent hours. Use the cheapest qualifying core pair, excluding low volume pairs over `daily`.
 * Items without trades on a usable path in those hours have no entry.
 */
export function marketExchangeRecentPrices(
    snapshots: Pick<ExchangeSnapshot, "marketId" | "hour" | "volumeTraded">[],
    daily: MarketExchangeDaily[],
    latestHour: number,
    itemIds: string[],
    game: Game = "poe1",
) {
    const firstHour = latestHour - (MARKET_EXCHANGE_RECENT_HOURS - 1) * 3600;
    const units = new Map<string, Map<string, number>>();
    const counted = new Set<string>();
    for (const snapshot of snapshots.toSorted((a, b) => (a.marketId < b.marketId ? -1 : 1))) {
        const ids = snapshot.marketId.split("|");
        const volumes = ids.map((id) => snapshot.volumeTraded?.[id] ?? 0);
        if (ids.length !== 2 || !volumes.every((volume) => volume > 0)) continue;
        if (snapshot.hour < firstHour || snapshot.hour > latestHour) continue;
        const key = ids.toSorted().join("|");
        // A pair stored under both orders reports the same trades; the first ID's copy counts.
        if (counted.has(`${snapshot.hour}:${key}`)) continue;
        counted.add(`${snapshot.hour}:${key}`);
        const weight = (snapshot.hour - firstHour) / 3600 + 1;
        const pair = units.get(key) ?? new Map<string, number>();
        for (const [index, id] of ids.entries())
            pair.set(id, (pair.get(id) ?? 0) + weight * volumes[index]!);
        units.set(key, pair);
    }
    const quote: Quote = (itemId, quoteId) => {
        const pair = units.get([itemId, quoteId].sort().join("|"));
        const item = pair?.get(itemId);
        const other = pair?.get(quoteId);
        return item && other ? other / item : undefined;
    };
    const rates = anchorRates(units, quote, game, dailyLiquidity(tradedDays(daily), game), itemIds);
    return new Map(
        itemIds.flatMap((id) => {
            const rate = rates.get(id);
            return rate ? [[id, rate.price] as const] : [];
        }),
    );
}

/** Units of `quoteId` per `itemId`: the latest hour's rate, else the newest traded day's. */
function pairRate(
    itemId: string,
    quoteId: string,
    currentQuote: Quote | undefined,
    days: Map<number, Map<string, MarketExchangeDaily>>,
    window: number[],
) {
    const fresh = currentQuote?.(itemId, quoteId);
    if (fresh) return fresh;
    for (const day of window.toReversed()) {
        const rate = days.get(day) && dailyQuote(days.get(day)!)(itemId, quoteId);
        if (rate) return rate;
    }
    return undefined;
}

/** The item's newest traded hour on the first of `candidates` (days, newest first) it traded. */
function latestTraded(
    days: Map<number, Map<string, MarketExchangeDaily>>,
    itemId: string,
    candidates: number[],
) {
    for (const day of candidates) {
        let latest: number | null = null;
        for (const [key, row] of days.get(day) ?? [])
            if (key.split("|").includes(itemId) && row.latestHour !== null)
                latest = Math.max(latest ?? 0, row.latestHour);
        if (latest !== null) return latest;
    }
    return null;
}

/** An hour needs more observations than this (listings, sales or units traded) to show an IQR. */
export const MARKET_IQR_MIN_COUNT = 8;

/**
 * An hour's interquartile range estimated from its lowest and highest rates and volume-weighted
 * rate: the digest has no individual trades, so it takes a triangular distribution over the range
 * whose mean is the volume-weighted rate. Null without a range or above MARKET_IQR_MIN_COUNT units.
 */
export function marketExchangeIqr(
    low: number | null,
    high: number | null,
    rate: number | null,
    units: number,
) {
    if (low === null || high === null || rate === null || !(units > MARKET_IQR_MIN_COUNT))
        return { p25: null, p75: null };
    const width = high - low;
    if (!(width > 0)) return { p25: low, p75: high };
    const peak = Math.min(high, Math.max(low, 3 * rate - low - high));
    const quantile = (q: number) =>
        q < (peak - low) / width
            ? low + Math.sqrt(q * width * (peak - low))
            : high - Math.sqrt((1 - q) * width * (high - peak));
    return { p25: quantile(0.25), p75: quantile(0.75) };
}

/**
 * One traded hour: the volume-weighted rate, the hour's lowest and highest rates, their estimated
 * interquartile range, and units traded.
 */
export type MarketExchangePoint = {
    hour: number;
    rate: number;
    low: number | null;
    high: number | null;
    p25: number | null;
    p75: number | null;
    units: number;
};

export type MarketExchangePairHistory = {
    quoteId: string;
    name: string;
    /** Units of the other item per unit, per traded hour. */
    hours: MarketExchangePoint[];
    /** Divine equivalent of the newest trade at that hour’s exchange rates. */
    divine?: number | null;
    lowVolume: boolean;
};

/**
 * An item's hourly history: its price in Divine Orbs (directly or through another item, whose own
 * price scales the pair's lowest and highest rates) and units traded per hour, and each pair's
 * hourly rates. `snapshots` hold the item's markets and the Divine Orb markets of the items it
 * trades against. Pairs low volume for the item over `snapshots` keep their rates but do not price it.
 */
export function marketExchangeHistory(
    snapshots: ExchangeSnapshot[],
    itemId: string,
    describe: Describe,
    game: Game = "poe1",
) {
    const core = CORE[game];
    const [, ...currencies] = MARKET_PRICE_CURRENCIES[game];
    const isLowVolume = hourlyLiquidity(snapshots, game);
    const pairs = new Map<string, MarketExchangePairHistory>();
    const prices: (Omit<MarketExchangePoint, "rate"> & {
        price: number | null;
        /** Divine Orbs per unit of each of the game's other price currencies that hour. */
        currencyRates: Record<string, number>;
        via: string | null;
    })[] = [];
    const hours = Map.groupBy(snapshots, (snapshot) => snapshot.hour);
    for (const [hour, rows] of [...hours].sort(([a], [b]) => a - b)) {
        const {
            rates,
            full,
            pairKeys,
            thin,
            quote: rawQuote,
        } = hourRates(rows, hour, game, isLowVolume, [itemId, ...core]);
        const rate = itemId === DIVINE ? { price: 1, via: DIVINE } : rates.get(itemId);
        // A quote item's divine value from its own Divine Orb pair, else through the second
        // price currency.
        const second = rates.get(core[1]!)?.price;
        const direct = (id: string) => {
            const viaSecond = rawQuote(id, core[1]!);
            return rawQuote(id, DIVINE) ?? (viaSecond && second ? viaSecond * second : undefined);
        };
        let leg: ReturnType<typeof full> = null;
        let units = 0;
        for (const key of pairKeys) {
            const ids = key.split("|");
            if (ids.length !== 2 || !ids.includes(itemId)) continue;
            const quoteId = ids.find((id) => id !== itemId)!;
            const quote = full(itemId, quoteId);
            if (!quote?.itemVolume) continue;
            if (quoteId === rate?.via) leg = quote;
            units += quote.itemVolume;
            const existing = pairs.get(quoteId);
            const name = existing?.name ?? describe(quoteId)?.name;
            if (!name) continue;
            const pair = existing ?? {
                quoteId,
                name,
                hours: [],
                lowVolume: false,
            };
            pair.lowVolume = isLowVolume(itemId, quoteId) || thin(itemId, quoteId);
            const scale =
                quoteId === DIVINE
                    ? 1
                    : core.includes(itemId)
                      ? direct(quoteId)
                      : (rates.get(quoteId)?.price ?? direct(quoteId));
            pair.divine = scale ? quote.amount * scale : null;
            pair.hours.push({
                hour,
                rate: quote.amount,
                low: quote.low,
                high: quote.high,
                ...marketExchangeIqr(quote.low, quote.high, quote.amount, quote.itemVolume),
                units: quote.itemVolume,
            });
            pairs.set(quoteId, pair);
        }
        if (!units) continue;
        const scale = rate && leg?.amount ? rate.price / leg.amount : undefined;
        const low = leg?.low && scale ? leg.low * scale : null;
        const high = leg?.high && scale ? leg.high * scale : null;
        prices.push({
            hour,
            price: rate?.price ?? null,
            currencyRates: Object.fromEntries(
                currencies.flatMap((currency) => {
                    const value = rates.get(listingCurrencyId(currency, game)!)?.price;
                    return value ? [[currency, value]] : [];
                }),
            ),
            low,
            high,
            ...marketExchangeIqr(low, high, rate?.price ?? null, leg?.itemVolume ?? 0),
            via: rate?.via ?? null,
            units,
        });
    }
    return {
        prices,
        pairs: [...pairs.values()].sort(
            (a, b) =>
                b.hours.reduce((sum, point) => sum + point.units, 0) -
                    a.hours.reduce((sum, point) => sum + point.units, 0) ||
                a.name.localeCompare(b.name),
        ),
    };
}
