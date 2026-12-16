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

const CHAOS = exchangeCurrencyId("chaos")!;
export const DIVINE = exchangeCurrencyId("divine")!;
const EXALTED = exchangeCurrencyId("exalted")!;
const DAY = 86400;

/** Days of exchange trades behind the list's trend, volume, most traded pair and stale prices. */
export const MARKET_EXCHANGE_DAYS = 7;

/** The currency exchange prices are given in: chaos for PoE 1, exalted for PoE 2. */
export type MarketExchangeUnit = "chaos" | "exalted";

export function marketExchangeUnit(realm: string): MarketExchangeUnit {
    return realm === "poe2" ? "exalted" : "chaos";
}

export function marketExchangeUnitId(unit: MarketExchangeUnit) {
    return unit === "exalted" ? EXALTED : CHAOS;
}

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
    const unit = marketExchangeUnitId(marketExchangeUnit(realm));
    return Object.fromEntries(
        MARKET_PRICE_CURRENCIES[game].flatMap((currency) => {
            const id = listingCurrencyId(currency, game);
            if (id === unit) return [[currency, 1]];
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

/**
 * A pair trading in under this share of the hours of an item's busiest pair is low volume for that
 * item. Hours rather than units, since a pair's units are not comparable: Divine Orb's Exalted Orb
 * pair trades every hour with under 1% of its units, while Mirror of Kalandra's Chaos Orb pair
 * traded once.
 */
export const MARKET_EXCHANGE_LOW_VOLUME_SHARE = 0.1;

/**
 * Whether a pair is low volume for one of its items, from each pair's traded hours. A pair without
 * counted hours is not. An item's busiest pair never is, so every item that traded keeps a pair.
 */
function lowVolumeCheck(pairHours: Map<string, number>): IsLowVolume {
    const busiest = new Map<string, number>();
    for (const [key, hours] of pairHours)
        for (const id of key.split("|")) busiest.set(id, Math.max(busiest.get(id) ?? 0, hours));
    return (itemId, otherId) => {
        const hours = pairHours.get([itemId, otherId].sort().join("|"));
        return (
            hours !== undefined &&
            hours < (busiest.get(itemId) ?? 0) * MARKET_EXCHANGE_LOW_VOLUME_SHARE
        );
    };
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
 * Units of `anchor` per unit of every item with a usable path: its own anchor pair, or else a
 * pair with an item that has one (divine first, then chaos or exalted, then by ID). A pair that is
 * low volume for an item never prices it, even as its only path in that period.
 */
function anchorRates(
    pairs: ReadonlyMap<string, unknown>,
    quote: Quote,
    anchor: string,
    isLowVolume: IsLowVolume,
    requested?: string[],
) {
    const rates = new Map<string, AnchorRate>();
    const direct = new Map<string, number | undefined>();
    const directPrice = (id: string) => {
        if (!direct.has(id))
            direct.set(id, isLowVolume(id, anchor) ? undefined : quote(id, anchor));
        return direct.get(id);
    };
    const unresolved = new Set<string>();
    for (const item of requested ?? new Set([...pairs.keys()].flatMap((key) => key.split("|")))) {
        if (item === anchor) continue;
        const price = directPrice(item);
        if (price) rates.set(item, { price, via: anchor });
        else unresolved.add(item);
    }
    if (!unresolved.size) return rates;
    const candidates = new Map<string, string[]>();
    const addBridge = (id: string, bridge: string) => {
        if (!unresolved.has(id) || isLowVolume(id, bridge)) return;
        const existing = candidates.get(id);
        if (existing) existing.push(bridge);
        else candidates.set(id, [bridge]);
    };
    for (const key of pairs.keys()) {
        const [a, b] = key.split("|");
        if (!a || !b || a === anchor || b === anchor) continue;
        addBridge(a, b);
        addBridge(b, a);
    }
    const priority = (id: string) => (id === DIVINE ? 0 : id === CHAOS || id === EXALTED ? 1 : 2);
    for (const [item, bridges] of candidates) {
        for (const bridge of bridges.sort(
            (a, b) => priority(a) - priority(b) || (a < b ? -1 : a > b ? 1 : 0),
        )) {
            const bridgePrice = directPrice(bridge);
            if (!bridgePrice) continue;
            const amount = quote(item, bridge);
            const converted = amount && amount * bridgePrice;
            if (converted && Number.isFinite(converted)) {
                rates.set(item, { price: converted, via: bridge });
                break;
            }
        }
    }
    return rates;
}

/**
 * Anchor rates from one hour's snapshots, where both orders of a pair must agree, and the items
 * of every pair in which both sides traded.
 */
function hourRates(
    snapshots: ExchangeSnapshot[],
    hour: number,
    anchor: string,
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
    return {
        rates: anchorRates(pairs, quote, anchor, isLowVolume, requested),
        pairKeys: pairs.keys(),
        quote,
        full,
        traded,
    };
}

/** Each day's anchor rates from that day's volume-weighted pair prices. */
function exchangeDailyRates(
    days: Map<number, Map<string, MarketExchangeDaily>>,
    anchor: string,
    isLowVolume: IsLowVolume,
    requested?: string[],
) {
    const result = new Map<number, Map<string, AnchorRate>>();
    for (const [day, pairs] of days)
        result.set(day, anchorRates(pairs, dailyQuote(pairs), anchor, isLowVolume, requested));
    return result;
}

/** Each pair's traded hours over the given days. */
function dailyPairHours(days: Map<number, Map<string, MarketExchangeDaily>>) {
    const hours = new Map<string, number>();
    for (const pairs of days.values())
        for (const [key, row] of pairs) hours.set(key, (hours.get(key) ?? 0) + row.tradedHours);
    return hours;
}

/** Each pair's hours in which both sides traded, counting both orders of a pair once. */
function snapshotPairHours(snapshots: ExchangeSnapshot[]) {
    const traded = new Map<string, Set<number>>();
    for (const snapshot of snapshots) {
        const ids = snapshot.marketId.split("|");
        if (ids.length !== 2 || !ids.every((id) => snapshot.volumeTraded?.[id])) continue;
        const key = ids.toSorted().join("|");
        traded.set(key, (traded.get(key) ?? new Set()).add(snapshot.hour));
    }
    return new Map([...traded].map(([key, hours]) => [key, hours.size]));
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
    divineTrend: MarketPriceTrend;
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
 * One row per `listed` item and per item traded in the latest hour, priced in `unit`. `snapshots`
 * are the latest hour's markets plus the preceding hours needed for the 72-hour trend.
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
    unit: MarketExchangeUnit = "chaos",
    output: "listed" | "listed-and-traded" = "listed-and-traded",
): MarketExchangeRow[] {
    const anchor = marketExchangeUnitId(unit);
    const days = tradedDays(daily);
    const isLowVolume = lowVolumeCheck(dailyPairHours(days));
    const byHour = Map.groupBy(snapshots, (snapshot) => snapshot.hour);
    const requested = output === "listed" ? [...new Set([...listed, DIVINE])] : undefined;
    const recentHours = Array.from(
        { length: MARKET_TREND_HOURS },
        (_, index) => latestHour - (MARKET_TREND_HOURS - 1 - index) * 3600,
    ).map((hour) => hourRates(byHour.get(hour) ?? [], hour, anchor, isLowVolume, requested));
    const current = recentHours.at(-1)!;
    const dayRates = exchangeDailyRates(days, anchor, isLowVolume, requested);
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
            itemId === anchor && days.has(day)
                ? 1
                : (dayRates.get(day)?.get(itemId)?.price ?? null),
        );
        const fresh =
            itemId === anchor
                ? current.traded.has(anchor)
                    ? { price: 1, via: anchor }
                    : undefined
                : current.rates.get(itemId);
        const staleDay = window.findLast((_, index) => history[index] !== null);
        const stale =
            staleDay === undefined
                ? undefined
                : itemId === anchor
                  ? { price: 1, via: anchor }
                  : dayRates.get(staleDay)!.get(itemId)!;
        const price = fresh ?? stale ?? null;
        const hourly = recentHours.map(({ rates, traded }) =>
            itemId === anchor
                ? traded.has(anchor)
                    ? 1
                    : null
                : (rates.get(itemId)?.price ?? null),
        );
        const trend = marketPriceTrend(hourly, history);
        const inDivines = (price: number | null, divine: number | undefined) =>
            price !== null && divine ? price / divine : null;
        const divineTrend = marketPriceTrend(
            hourly.map((price, i) => inDivines(price, recentHours[i]!.rates.get(DIVINE)?.price)),
            history.map((price, i) =>
                inDivines(price, dayRates.get(window[i]!)?.get(DIVINE)?.price),
            ),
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
                divineTrend,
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
 * Units of `unit` per unit of each of `itemIds` over the MARKET_EXCHANGE_RECENT_HOURS hours to
 * `latestHour`, so one hour's outlying trades cannot set the price alone. Each pair's units are
 * summed with the latest hour counting MARKET_EXCHANGE_RECENT_HOURS times and each earlier hour
 * once less, which makes the rate a volume-weighted harmonic mean of the hourly rates that favours
 * recent hours. Items are then priced as on a day: directly, or through divine, chaos or exalted,
 * or another item. Pairs low volume for an item over `daily` do not price it. Items without trades
 * on a usable path in those hours have no entry.
 */
export function marketExchangeRecentPrices(
    snapshots: Pick<ExchangeSnapshot, "marketId" | "hour" | "volumeTraded">[],
    daily: MarketExchangeDaily[],
    latestHour: number,
    itemIds: string[],
    unit: MarketExchangeUnit = "chaos",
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
    const isLowVolume = lowVolumeCheck(dailyPairHours(tradedDays(daily)));
    const rates = anchorRates(units, quote, marketExchangeUnitId(unit), isLowVolume, itemIds);
    return new Map([...rates].map(([itemId, rate]) => [itemId, rate.price]));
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
    /** Traded in under MARKET_EXCHANGE_LOW_VOLUME_SHARE of the hours of the item's busiest pair. */
    lowVolume: boolean;
};

/**
 * An item's hourly history: its price in `unit` (directly or through another item, whose own price
 * scales the pair's lowest and highest rates) and units traded per hour, and each pair's hourly
 * rates. `snapshots` hold the item's markets and the `unit` markets of the items it trades against.
 * Pairs low volume for the item over `snapshots` keep their rates but do not price it.
 */
export function marketExchangeHistory(
    snapshots: ExchangeSnapshot[],
    itemId: string,
    describe: Describe,
    unit: MarketExchangeUnit = "chaos",
) {
    const anchor = marketExchangeUnitId(unit);
    const isLowVolume = lowVolumeCheck(snapshotPairHours(snapshots));
    const pairs = new Map<string, MarketExchangePairHistory>();
    const prices: (Omit<MarketExchangePoint, "rate"> & {
        price: number | null;
        divineRate: number | null;
        via: string | null;
    })[] = [];
    const hours = Map.groupBy(snapshots, (snapshot) => snapshot.hour);
    for (const [hour, rows] of [...hours].sort(([a], [b]) => a - b)) {
        const { rates, full, pairKeys } = hourRates(rows, hour, anchor, isLowVolume, [
            itemId,
            DIVINE,
        ]);
        const rate = itemId === anchor ? { price: 1, via: anchor } : rates.get(itemId);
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
                lowVolume: isLowVolume(itemId, quoteId),
            };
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
        const scale = rate?.via === anchor ? 1 : rate ? full(rate.via, anchor)?.amount : undefined;
        const low = leg?.low && scale ? leg.low * scale : null;
        const high = leg?.high && scale ? leg.high * scale : null;
        prices.push({
            hour,
            price: rate?.price ?? null,
            divineRate: rates.get(DIVINE)?.price ?? null,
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
