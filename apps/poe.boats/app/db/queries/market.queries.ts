import {
    exchangeCurrencyId,
    exchangeSnapshotSchema,
    gemVariantMatches,
    MAP_VALUE_SEPARATOR,
    mapVariantConditions,
    marketBaseEntry,
    marketBaseVariantValues,
    marketLeagueTracked,
    marketObservationRange,
    TEMPLE_CHRONICLE,
    TRANSFIGURED_GEMS,
    VAAL_GEMS,
} from "@poe-tools/market";
import {
    and,
    asc,
    desc,
    eq,
    gt,
    gte,
    inArray,
    isNotNull,
    like,
    lte,
    max,
    min,
    ne,
    notInArray,
    or,
    type SQL,
    type SQLWrapper,
    sql,
    sum,
} from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { stashGame } from "~/db/helpers/stash-game";
import { tMarketExchangeSummary as summary } from "~/db/schema/market.exchange-summary";
import { tStashCurrencyDaily } from "~/db/schema/stash.currency-daily";
import { tStashCurrencyMarket } from "~/db/schema/stash.currency-market";
import { tStashHourCoverage } from "~/db/schema/stash.hour-coverage";
import { tStashMarketDaily } from "~/db/schema/stash.market-daily";
import {
    type TStashUniqueHourlyS,
    tStashMarket,
    tStashMarketHour,
    tStashUniqueHourly,
} from "~/db/schema/stash.unique-hourly";
import { marketSignatureValues, withAnyVariants } from "~/lib/market-any-variants";
import { marketBaseDescription } from "~/lib/market-bases";
import { marketCategory, marketCategoryFilter } from "~/lib/market-categories.server";
import {
    MARKET_EXCHANGE_DAYS,
    MARKET_EXCHANGE_RECENT_HOURS,
    MARKET_EXCHANGE_UNIT,
    type MarketExchangeRow,
    marketExchangeHistory,
    marketExchangeNoRecentVolume,
    marketExchangePriceRates,
    marketExchangeRecentPrices,
    marketExchangeRecentVolume,
    marketExchangeRows,
    marketPriceCurrencyIds,
} from "~/lib/market-exchange";
import { marketExchangeItem, searchPoe2Uniques } from "~/lib/market-exchange.server";
import { marketSettings } from "~/lib/market-kinds";
import {
    MARKET_PRICE_DAYS,
    MARKET_TREND_HOURS,
    type MarketPriceTrend,
    marketPriceTrendFromHours,
} from "~/lib/market-price-change";
import { MARKET_PRICE_CURRENCIES } from "~/lib/market-price-currencies";
import {
    chaosRatesByHour,
    marketDisplayRate,
    marketGame,
    marketPriceRates,
    marketProtectedAsk,
    mergeMarketPrices,
    mergeMarketRows,
    mergePriceSummaries,
} from "~/lib/market-price-merge";
import { isModPool, MOD_POOL_KINDS, modPoolMod, modPoolValues } from "~/lib/mod-pools";
import { poe2OrbRates } from "~/lib/poe2-orb-rates";
import {
    type MarketExchangeItemInput,
    type MarketFilters,
    type MarketOrder,
    marketCorruption,
    marketFiltersSchema,
    marketIdentification,
    type Poe2MarketFilters,
} from "~/schemas/market";
import type { WatchListPricesInput, WatchPairRate } from "~/schemas/watch-lists";
import { type Span, traceQuery, traceSpan } from "~/services/tracing.server";
import { cachedExchangeValue, exchangePricingCache } from "./exchange-pricing-cache.server";
import {
    type ExchangeDay,
    exchangePricingBook,
    expandPricingInputs,
    type PriceBook,
} from "./exchange-pricing-inputs.server";
import { exchangeSnapshotGroups, exchangeSnapshots } from "./exchange-snapshots.queries";
import { marketRateSnapshots } from "./market-rates.queries";
import { marketLeagueCalendar } from "./stash-league.queries";
import { utcDay } from "./stash-rollups.queries";

const PAGE_SIZE = 50;
/** Forbidden jewels list every notable on one page, so each class and ascendancy is complete. */
const FORBIDDEN_PAGE_SIZE = 1000;
const CHAOS = exchangeCurrencyId("chaos")!;

/** The realm's game's stash tables. */
function marketTables(realm: string) {
    const game = stashGame(realm);
    return {
        market: tStashUniqueHourly[game],
        daily: tStashMarketDaily[game],
        currencyDaily: tStashCurrencyDaily[game],
        currencyMarket: tStashCurrencyMarket[game],
        hourCoverage: tStashHourCoverage[game],
    };
}
type MarketTable = ReturnType<typeof marketTables>["market"];
type DailyTable = ReturnType<typeof marketTables>["daily"];

/** Gem level, quality and corruption band filters list only the gem markets they allow. */
function gemFilter(daily: DailyTable, filters: MarketFilters) {
    const matches = gemVariantMatches(filters);
    if (!matches) return undefined;
    const allowed = or(
        ...matches.map(({ values, corrupted }) =>
            and(
                inArray(daily.signatureValue, values),
                corrupted === undefined ? undefined : eq(daily.corrupted, corrupted),
            ),
        ),
    );
    return allowed ? and(eq(daily.signatureKind, "gem"), allowed) : sql`false`;
}

/**
 * Map mod count, Atlas Drops, delirium, content and influence filters list only the map markets
 * they allow, testing whole parts of the value (wrapped in separators, so `Elder` is not found in
 * `Elder Guardian`).
 */
function mapFilter(daily: DailyTable, filters: MarketFilters) {
    const conditions = mapVariantConditions(filters);
    if (!conditions) return undefined;
    const value = sql`concat(${MAP_VALUE_SEPARATOR}, ${daily.signatureValue}, ${MAP_VALUE_SEPARATOR})`;
    const position = (part: string) =>
        sql`locate(${`${MAP_VALUE_SEPARATOR}${part}${MAP_VALUE_SEPARATOR}`}, ${value})`;
    return and(
        eq(daily.signatureKind, "map"),
        ...conditions.map(
            ({ anyOf, noneOf }) =>
                or(
                    ...anyOf.map((part) => sql`${position(part)} > 0`),
                    noneOf &&
                        (and(...noneOf.map((part) => sql`${position(part)} = 0`)) ?? sql`true`),
                ) ?? sql`false`,
        ),
    );
}

/** Item level, link and quality filters list only the crafting base markets they allow. */
function baseFilter(daily: DailyTable, filters: MarketFilters) {
    const values = marketBaseVariantValues(filters);
    if (!values) return undefined;
    return values.length ? inArray(daily.signatureValue, values) : sql`false`;
}

/** The transfigured and Vaal filters list only gem markets, among `gems` or the rest. */
function gemListFilter(
    daily: DailyTable,
    state: MarketFilters["gemVaal"],
    gems: readonly string[],
) {
    if (state === "all") return undefined;
    return and(
        eq(daily.signatureKind, "gem"),
        state === "true" ? inArray(daily.itemKey, [...gems]) : notInArray(daily.itemKey, [...gems]),
    );
}

/** Without a `links` filter, an item page merges every link count, as the market list does. */
function linksMatch(market: MarketTable, filters: MarketFilters) {
    return filters.links === undefined ? undefined : eq(market.links, Number(filters.links));
}

/** Markets track merchant tabs only; rows stored before ingest dropped the rest stay unread. */
function merchantTab(table: MarketTable | DailyTable) {
    return eq(table.tab, "merchant");
}

/**
 * Merges one hour's rows of a market, which spans link counts unless the filters pick one, so the
 * result has none.
 */
function mergeMarket(rows: TStashUniqueHourlyS[]) {
    const {
        links: _links,
        tab: _tab,
        priceChaos: _priceChaos,
        priceDivine: _priceDivine,
        allTabsPriceChaos: _allTabsPriceChaos,
        allTabsPriceDivine: _allTabsPriceDivine,
        ...row
    } = mergeMarketRows(rows);
    return row;
}

export type MarketRowKey = Pick<
    TStashUniqueHourlyS,
    "itemKey" | "identified" | "corrupted" | "signatureKind" | "signatureValue"
>;

/** Lists only these stash markets and exchange items, ignoring category, search and pages. */
export type MarketSelection = { markets: MarketRowKey[]; exchange: string[] };

function marketSelectionFilter(daily: DailyTable, markets: MarketRowKey[]) {
    return or(
        ...markets.map((key) =>
            and(
                eq(daily.itemKey, key.itemKey),
                eq(daily.identified, key.identified),
                eq(daily.corrupted, key.corrupted),
                eq(daily.signatureKind, key.signatureKind),
                eq(daily.signatureValue, key.signatureValue),
            ),
        ),
    );
}

function marketRowKey(row: MarketRowKey, hour: number) {
    return JSON.stringify([
        hour,
        row.itemKey,
        Boolean(row.identified),
        Boolean(row.corrupted),
        row.signatureKind,
        row.signatureValue,
    ]);
}

/** One row per hour. */
function mergeByHour(rows: TStashUniqueHourlyS[]) {
    const hours = Map.groupBy(rows, (row) => row.hour);
    return [...hours.values()].map(mergeMarket).sort((a, b) => a.hour - b.hour);
}

/** Each listed market's latest-hour row, in list order. */
async function marketLatestRows<
    Market extends MarketRowKey & {
        latestHour: number;
        periodSales: number;
        periodRemovals: number;
        periodPending: number;
    },
>(db: TDatabase, filters: MarketFilters, markets: Market[]) {
    if (!markets.length) return [];
    const { market } = marketTables(filters.realm);
    const rows = await traceQuery(
        "market.latest_rows",
        db
            .select()
            .from(market)
            .where(
                and(
                    eq(market.realm, filters.realm),
                    eq(market.league, filters.league),
                    merchantTab(market),
                    or(
                        ...markets.map((entry) =>
                            and(
                                eq(market.hour, entry.latestHour),
                                eq(market.itemKey, entry.itemKey),
                                eq(market.identified, entry.identified),
                                eq(market.corrupted, entry.corrupted),
                                eq(market.signatureKind, entry.signatureKind),
                                eq(market.signatureValue, entry.signatureValue),
                            ),
                        ),
                    ),
                ),
            ),
    );
    const byMarket = Map.groupBy(rows, (row) => marketRowKey(row, row.hour));
    return markets.flatMap((entry) => {
        const group = byMarket.get(marketRowKey(entry, entry.latestHour));
        if (!group) return [];
        return [
            {
                ...mergeMarket(group),
                rank: 1,
                periodSales: entry.periodSales,
                periodRemovals: entry.periodRemovals,
                periodPending: entry.periodPending,
            },
        ];
    });
}

/** Hours and UTC days of likely sales the market list charts. */
const RECENT_SALE_HOURS = 24;
const RECENT_SALE_DAYS = 7;

export type MarketRecentSales = { hourly: number[]; daily: number[] };

/**
 * Likely sales of each listed market in each of the latest 24 hours and 7 UTC days to
 * `latestHour`, oldest first, keyed by `marketRowKey(row, 0)`.
 */
async function marketRecentSales(
    db: TDatabase,
    filters: MarketFilters,
    markets: MarketRowKey[],
    latestHour: number,
) {
    const sales = new Map<string, MarketRecentSales>();
    if (!markets.length) return sales;
    const { market, daily } = marketTables(filters.realm);
    const itemKeys = [...new Set(markets.map((row) => row.itemKey))];
    const firstHour = latestHour - (RECENT_SALE_HOURS - 1) * 3600;
    const firstDay = utcDay(latestHour) - (RECENT_SALE_DAYS - 1) * 86400;
    const [hours, days] = await Promise.all([
        traceQuery(
            "market.recent_sales_hourly",
            db
                .select({
                    hour: market.hour,
                    itemKey: market.itemKey,
                    identified: market.identified,
                    corrupted: market.corrupted,
                    signatureKind: market.signatureKind,
                    signatureValue: market.signatureValue,
                    sales: sql<number>`sum(${market.likelySales})`.mapWith(Number),
                })
                // The view finds the page's markets by (realm, league, item key), then their hours.
                .from(market)
                .where(
                    and(
                        eq(market.realm, filters.realm),
                        eq(market.league, filters.league),
                        inArray(market.itemKey, itemKeys),
                        gte(market.hour, firstHour),
                        lte(market.hour, latestHour),
                        merchantTab(market),
                    ),
                )
                .groupBy(
                    market.hour,
                    market.itemKey,
                    market.identified,
                    market.corrupted,
                    market.signatureKind,
                    market.signatureValue,
                ),
        ),
        traceQuery(
            "market.recent_sales_daily",
            db
                .select({
                    day: daily.day,
                    itemKey: daily.itemKey,
                    identified: daily.identified,
                    corrupted: daily.corrupted,
                    signatureKind: daily.signatureKind,
                    signatureValue: daily.signatureValue,
                    sales: sql<number>`sum(${daily.likelySales})`.mapWith(Number),
                })
                .from(daily)
                .where(
                    and(
                        eq(daily.realm, filters.realm),
                        eq(daily.league, filters.league),
                        gte(daily.day, firstDay),
                        lte(daily.day, latestHour),
                        inArray(daily.itemKey, itemKeys),
                        merchantTab(daily),
                    ),
                )
                .groupBy(
                    daily.day,
                    daily.itemKey,
                    daily.identified,
                    daily.corrupted,
                    daily.signatureKind,
                    daily.signatureValue,
                ),
        ),
    ]);
    const entry = (row: MarketRowKey) => {
        const key = marketRowKey(row, 0);
        let found = sales.get(key);
        if (!found) {
            found = {
                hourly: Array(RECENT_SALE_HOURS).fill(0),
                daily: Array(RECENT_SALE_DAYS).fill(0),
            };
            sales.set(key, found);
        }
        return found;
    };
    for (const row of hours) entry(row).hourly[(row.hour - firstHour) / 3600]! += row.sales;
    for (const row of days) entry(row).daily[(row.day - firstDay) / 86400]! += row.sales;
    return sales;
}

/**
 * Each listed market's price trend to `latestHour` in the filters' currency, from the price locked
 * on its market hours (as the list's price cell shows it), keyed by `marketRowKey(row, 0)`. Chaos
 * and divine read their locked columns; another currency converts the chaos price at each hour's
 * rate.
 */
async function marketRecentPrices(
    db: TDatabase,
    filters: MarketFilters,
    markets: MarketRowKey[],
    latestHour: number,
) {
    const trends = new Map<string, MarketPriceTrend>();
    if (!markets.length) return trends;
    const { market } = marketTables(filters.realm);
    const locked = filters.currency === "divine" ? market.priceDivine : market.priceChaos;
    const rows = await traceQuery(
        "market.recent_prices",
        db
            .select({
                hour: market.hour,
                itemKey: market.itemKey,
                identified: market.identified,
                corrupted: market.corrupted,
                signatureKind: market.signatureKind,
                signatureValue: market.signatureValue,
                price: sql<number>`max(${locked})`.mapWith(Number),
            })
            .from(market)
            .where(
                and(
                    eq(market.realm, filters.realm),
                    eq(market.league, filters.league),
                    inArray(market.itemKey, [...new Set(markets.map((row) => row.itemKey))]),
                    or(
                        ...markets.map((entry) =>
                            and(
                                eq(market.itemKey, entry.itemKey),
                                eq(market.identified, entry.identified),
                                eq(market.corrupted, entry.corrupted),
                                eq(market.signatureKind, entry.signatureKind),
                                eq(market.signatureValue, entry.signatureValue),
                            ),
                        ),
                    ),
                    gte(market.hour, utcDay(latestHour) - (MARKET_PRICE_DAYS - 1) * 86400),
                    lte(market.hour, latestHour),
                    merchantTab(market),
                    isNotNull(locked),
                ),
            )
            .groupBy(
                market.hour,
                market.itemKey,
                market.identified,
                market.corrupted,
                market.signatureKind,
                market.signatureValue,
            ),
    );
    const rates =
        filters.currency === "chaos" || filters.currency === "divine"
            ? undefined
            : await marketChaosRates(db, filters, [], [...new Set(rows.map((row) => row.hour))]);
    const points = Map.groupBy(
        rows.map((row) => {
            const toChaos = rates && marketDisplayRate(rates, "chaos", row.hour)(filters.currency);
            return {
                key: marketRowKey(row, 0),
                hour: row.hour,
                price: rates ? (toChaos ? row.price / toChaos : null) : row.price,
            };
        }),
        (point) => point.key,
    );
    for (const [key, hours] of points)
        trends.set(key, marketPriceTrendFromHours(hours, latestHour));
    return trends;
}

/** Null for a Cluster Jewel, whose base type already says all of it. */
function baseDescription(baseType: string) {
    const entry = marketBaseEntry(baseType);
    return entry ? marketBaseDescription(entry) : null;
}

type MarketView = "all" | "list" | "history";

export function getMarketData(
    db: TDatabase,
    input: MarketFilters,
    view: MarketView = "all",
    selection?: MarketSelection,
) {
    return traceSpan("market.data", (span) => readMarketData(db, input, view, span, selection));
}

export async function getMarketSeasons(
    db: TDatabase,
    realm: string,
    exchangeHour = marketObservationRange().latestHour,
) {
    const [stashSeasons, exchangeSeasons, calendar] = await Promise.all([
        marketStashSeasons(db, realm),
        marketExchangeSeasons(db, realm, exchangeHour),
        marketLeagueCalendar(db, realm),
    ]);
    const byLeague = new Map(stashSeasons.map((season) => [season.league, season]));
    for (const { league, firstHour, latestHour } of exchangeSeasons) {
        const season = { league, firstHour, latestHour };
        const existing = byLeague.get(season.league);
        byLeague.set(
            season.league,
            existing
                ? {
                      league: season.league,
                      firstHour: Math.min(Number(existing.firstHour), Number(season.firstHour)),
                      latestHour: Math.max(Number(existing.latestHour), Number(season.latestHour)),
                  }
                : season,
        );
    }
    const seasons = activeFirst(
        [...byLeague.values()].sort((a, b) => Number(b.latestHour) - Number(a.latestHour)),
        calendar,
    );
    return { seasons, exchangeSeasons };
}

async function readMarketData(
    db: TDatabase,
    input: MarketFilters,
    view: MarketView,
    span: Span,
    selection?: MarketSelection,
) {
    const { market, daily } = marketTables(input.realm);
    const exchangeHour = marketObservationRange().latestHour;
    const { seasons, exchangeSeasons } = await getMarketSeasons(db, input.realm, exchangeHour);
    const settings = marketSettings(input.category);
    const filters = {
        ...input,
        league: input.league || seasons[0]?.league || "",
        corruption: marketCorruption(input),
        identification: marketIdentification(input),
    };
    span.setAttributes({
        "market.view": view,
        "market.realm": filters.realm,
        "market.league": filters.league,
        "market.category": filters.category,
        "market.order": filters.order,
        "market.days": filters.days,
        "market.page": filters.page,
        "market.currency": filters.currency,
        "market.identification": filters.identification,
        "market.corruption": filters.corruption,
        "market.search": Boolean(filters.q),
        "market.item": Boolean(filters.item),
        "market.selected_markets": selection?.markets.length ?? -1,
    });
    const season = seasons.find((entry) => entry.league === filters.league);
    const latestHour = Number(season?.latestHour ?? 0);
    const pageSize = settings.layout === "pairs" ? FORBIDDEN_PAGE_SIZE : PAGE_SIZE;
    // Windows start at UTC midnight so lists sum whole days of `stash_market_daily`.
    const windowStart = utcDay(latestHour - Number(filters.days) * 86400 + 3600);
    const scope = and(
        eq(market.realm, filters.realm),
        eq(market.league, filters.league),
        gte(market.hour, windowStart),
        merchantTab(market),
    );
    const signatureValues = marketSignatureValues({
        itemKey: filters.item ?? "",
        identified: filters.identified === "true",
        corrupted: filters.corrupted === "true",
        signatureKind: filters.kind,
        signatureValue: filters.value,
    });
    const historyPromise =
        filters.item && view !== "list"
            ? traceQuery(
                  "market.history",
                  db
                      .select()
                      .from(market)
                      .where(
                          and(
                              scope,
                              eq(market.itemKey, filters.item),
                              eq(market.identified, filters.identified === "true"),
                              eq(market.corrupted, filters.corrupted === "true"),
                              eq(market.signatureKind, filters.kind),
                              inArray(market.signatureValue, [...signatureValues]),
                              linksMatch(market, filters),
                          ),
                      )
                      .orderBy(desc(market.hour))
                      // 90 days of hours per link count and merged market.
                      .limit(2160 * 3 * signatureValues.length),
              ).then((rows) =>
                  traceSpan("market.merge_history", () =>
                      // A merged market's hours keep its own value rather than their largest part's.
                      mergeByHour(rows).map((row) => ({ ...row, signatureValue: filters.value })),
                  ),
              )
            : Promise.resolve([]);
    // The Temples category lists every Chronicle of Atzoatl market at once, as variants of the item.
    const templeList = !filters.item && settings.layout === "temples";
    const variantsPromise =
        filters.item && view !== "list"
            ? marketVariants(db, filters, filters.item, windowStart)
            : templeList
              ? marketVariants(db, filters, TEMPLE_CHRONICLE, windowStart)
              : Promise.resolve([]);
    const modRowsPromise =
        filters.item && view !== "list" && isModPool(filters.kind)
            ? modPoolRows(db, filters, filters.item, scope, windowStart)
            : Promise.resolve(null);
    // Items listed on the exchange are priced from it; the rows query leaves out their stash listings.
    const summarySeason =
        view !== "history" && !selection && filters.category !== "all" && exchangeListed(filters)
            ? exchangeSeasons.find((entry) => entry.league === filters.league)
            : undefined;
    const categoryCache =
        summarySeason && !filters.q
            ? await exchangePricingCache(
                  db,
                  filters.realm,
                  filters.league,
                  exchangeHour,
                  exchangeRevision(summarySeason),
              )
            : undefined;
    const { value: listedMarkets } =
        season && view !== "history"
            ? await cachedExchangeValue(categoryCache, "markets", () =>
                  marketExchangeMarkets(db, filters, exchangeHour, "market.exchange_listed"),
              )
            : { value: [] };
    const listed = [...new Set(listedMarkets.flatMap((row) => row.marketId.split("|")))];
    const exchangeNames = [
        ...new Set(listed.flatMap((id) => marketExchangeItem(filters.realm, id)?.name ?? [])),
    ];
    const days = and(
        eq(daily.realm, filters.realm),
        eq(daily.league, filters.league),
        gte(daily.day, windowStart),
        merchantTab(daily),
    );
    const search = filters.q ? `%${filters.q.replace(/[\\%_]/g, "\\$&")}%` : undefined;
    // The price locked when the market's newest listed hour was written, as its price cell shows it.
    const priceDivisor =
        !season ||
        view === "history" ||
        filters.currency === "chaos" ||
        filters.currency === "divine"
            ? undefined
            : await marketDisplayCurrencyRate(db, filters, latestHour);
    const price =
        filters.currency === "divine"
            ? sql`max(${market.priceDivine})`
            : filters.currency === "chaos"
              ? sql`max(${market.priceChaos})`
              : sql`max(${market.priceChaos}) / ${priceDivisor ?? null}`;
    const listings = sql`sum(${market.listingCount})`;
    const sellers = sql`sum(${market.uniqueSellers})`;
    const latestRowOrders: Partial<Record<MarketOrder, SQL>> = {
        "price-asc": asc(price),
        "price-desc": desc(price),
        "listings-asc": asc(listings),
        "listings-desc": desc(listings),
        "sellers-asc": asc(sellers),
        "sellers-desc": desc(sellers),
    };
    let latestRowOrder = latestRowOrders[filters.order];
    const byChange =
        filters.order.startsWith("change-") ||
        filters.changeMin !== undefined ||
        filters.changeMax !== undefined;
    const latestRowFilters = [
        ...between(price, filters.priceMin, filters.priceMax),
        ...between(listings, filters.listingsMin, filters.listingsMax),
        ...between(sellers, filters.sellersMin, filters.sellersMax),
    ];
    // Ordering or filtering on the latest row's values must happen before pagination.
    const pageLatestRows = byChange || Boolean(latestRowOrder) || latestRowFilters.length > 0;
    const grouped = db
        .select({
            itemKey: daily.itemKey,
            identified: daily.identified,
            corrupted: daily.corrupted,
            signatureKind: daily.signatureKind,
            signatureValue: daily.signatureValue,
            latestHour: sql<number>`coalesce(max(${daily.listedHour}), max(${daily.latestHour}))`
                .mapWith(Number)
                .as("latest_hour"),
            periodSales: sql<number>`sum(${daily.likelySales})`.mapWith(Number).as("period_sales"),
            periodRemovals: sql<number>`sum(${daily.removedCount})`
                .mapWith(Number)
                .as("period_removals"),
            periodPending: sql<number>`sum(${daily.pendingCount})`
                .mapWith(Number)
                .as("period_pending"),
        })
        // A category's base types are a few index ranges; MySQL underrates them against long IN lists.
        // Search reads `name`, which the index does not cover.
        .from(
            daily,
            filters.category !== "all" && filters.category !== "other" && !search
                ? { forceIndex: "stash_market_daily_base_idx" }
                : undefined,
        )
        .where(
            and(
                days,
                marketCategoryFilter(filters, daily),
                gemFilter(daily, filters),
                mapFilter(daily, filters),
                settings.kind === "base" ? baseFilter(daily, filters) : undefined,
                gemListFilter(daily, filters.gemTransfigured, TRANSFIGURED_GEMS),
                gemListFilter(daily, filters.gemVaal, VAAL_GEMS),
                selection ? marketSelectionFilter(daily, selection.markets) : undefined,
                filters.identification === "all"
                    ? undefined
                    : eq(daily.identified, filters.identification === "true"),
                filters.corruption === "all"
                    ? undefined
                    : eq(daily.corrupted, filters.corruption === "true"),
                exchangeNames.length
                    ? or(notInArray(daily.baseType, exchangeNames), eq(daily.frameType, 3))
                    : undefined,
                search
                    ? or(
                          like(daily.name, search),
                          like(daily.itemKey, search),
                          like(daily.baseType, search),
                          like(daily.signatureValue, search),
                      )
                    : undefined,
            ),
        )
        .groupBy(
            daily.itemKey,
            daily.identified,
            daily.corrupted,
            daily.signatureKind,
            daily.signatureValue,
        )
        .having(({ periodSales }) =>
            and(...between(periodSales, filters.salesMin, filters.salesMax)),
        )
        .orderBy(({ periodSales, latestHour }) => [
            ...aggregateOrder(filters.order, periodSales, latestHour),
            filters.order === "name-desc" ? desc(daily.itemKey) : asc(daily.itemKey),
            asc(daily.identified),
            asc(daily.corrupted),
            asc(daily.signatureKind),
            asc(daily.signatureValue),
        ])
        .$dynamic();
    if (!pageLatestRows) grouped.limit(pageSize + 1).offset((filters.page - 1) * pageSize);
    const candidates = grouped.as("page");
    // Only change sorting or filtering needs price history for markets outside the page.
    async function changePage() {
        const start =
            filters.changeWindow === "7d"
                ? utcDay(latestHour) - 6 * 86400
                : latestHour - (filters.changeWindow === "3d" ? 71 : 23) * 3600;
        const block =
            filters.changeWindow === "7d"
                ? sql`floor(${market.hour}/86400)`
                : filters.changeWindow === "3d"
                  ? sql`floor((${market.hour}-${start})/21600)`
                  : sql`${market.hour}`;
        let value =
            filters.currency === "divine" ? sql`${market.priceDivine}` : sql`${market.priceChaos}`;
        if (filters.currency !== "divine" && filters.currency !== "chaos") {
            const hours = Array.from(
                { length: (latestHour - start) / 3600 + 1 },
                (_, i) => start + i * 3600,
            );
            const rates = await marketChaosRates(db, filters, [], hours);
            const cases = hours.map(
                (hour) =>
                    sql`when ${hour} then ${marketDisplayRate(rates, "chaos", hour)(filters.currency) ?? null}`,
            );
            value = sql`${market.priceChaos} / (case ${market.hour} ${sql.join(cases, sql` `)} end)`;
        }
        const {
            itemKey,
            identified,
            corrupted,
            signatureKind,
            signatureValue,
            periodSales,
            periodRemovals,
            periodPending,
        } = candidates;
        const partition = sql`partition by ${itemKey}, ${identified}, ${corrupted}, ${signatureKind}, ${signatureValue}`;
        // Latest priced hour in the first block, and latest priced hour overall. At the same hour
        // use the highest locked price across linked variants, matching marketRecentPrices.
        const first = sql`first_value(${value}) over (${partition} order by ${block}, ${market.hour} desc, ${value} desc)`;
        const last = sql`first_value(${value}) over (${partition} order by ${market.hour} desc, ${value} desc)`;
        const percent = sql`case when min(${block}) over (${partition}) < max(${block}) over (${partition})
            then 100 * (${last} / ${first} - 1) end`;
        return db
            .selectDistinct({
                itemKey,
                identified,
                corrupted,
                signatureKind,
                signatureValue,
                latestHour: candidates.latestHour,
                periodSales,
                periodRemovals,
                periodPending,
                change: percent.as("price_change"),
            })
            .from(candidates)
            .leftJoin(
                market,
                and(
                    eq(market.realm, filters.realm),
                    eq(market.league, filters.league),
                    merchantTab(market),
                    eq(market.itemKey, itemKey),
                    eq(market.identified, identified),
                    eq(market.corrupted, corrupted),
                    eq(market.signatureKind, signatureKind),
                    eq(market.signatureValue, signatureValue),
                    gte(market.hour, start),
                    lte(market.hour, latestHour),
                    gt(value, 0),
                ),
            )
            .as("changed");
    }
    const ranked = byChange ? await changePage() : undefined;
    if (ranked) {
        const delta = sql`max(${ranked.change})`;
        latestRowFilters.push(...between(delta, filters.changeMin, filters.changeMax));
        if (filters.order === "change-desc") latestRowOrder = desc(delta);
        if (filters.order === "change-asc") latestRowOrder = asc(delta);
    }
    const page = ranked ?? candidates;
    // One row per market: its latest hour's totals across its foil and non-foil rows.
    const marketsQuery = db
        .select({
            itemKey: page.itemKey,
            identified: page.identified,
            corrupted: page.corrupted,
            signatureKind: page.signatureKind,
            signatureValue: page.signatureValue,
            latestHour: page.latestHour,
            periodSales: page.periodSales,
            periodRemovals: page.periodRemovals,
            periodPending: page.periodPending,
        })
        .from(page)
        .innerJoin(
            market,
            and(
                eq(market.realm, filters.realm),
                eq(market.league, filters.league),
                eq(market.hour, page.latestHour),
                merchantTab(market),
                eq(market.itemKey, page.itemKey),
                eq(market.identified, page.identified),
                eq(market.corrupted, page.corrupted),
                eq(market.signatureKind, page.signatureKind),
                eq(market.signatureValue, page.signatureValue),
            ),
        )
        .groupBy(
            page.itemKey,
            page.identified,
            page.corrupted,
            page.signatureKind,
            page.signatureValue,
            page.latestHour,
            page.periodSales,
            page.periodRemovals,
            page.periodPending,
        )
        .having(and(...latestRowFilters))
        .orderBy(
            ...(latestRowOrder
                ? [
                      ...(filters.order.startsWith("price-") ? [asc(sql`${price} is null`)] : []),
                      ...(ranked && filters.order.startsWith("change-")
                          ? [asc(sql`max(${ranked.change}) is null`)]
                          : []),
                      latestRowOrder,
                  ]
                : aggregateOrder(filters.order, page.periodSales, page.latestHour)),
            filters.order === "name-desc" ? desc(page.itemKey) : asc(page.itemKey),
            asc(page.identified),
            asc(page.corrupted),
            asc(page.signatureKind),
            asc(page.signatureValue),
        )
        .$dynamic();
    if (pageLatestRows) marketsQuery.limit(pageSize + 1).offset((filters.page - 1) * pageSize);
    const rowsPromise =
        view === "history" || templeList || selection?.markets.length === 0
            ? Promise.resolve([])
            : traceQuery("market.rows", marketsQuery, {
                  "market.page_latest_rows": pageLatestRows,
                  "market.window_start": windowStart,
              }).then(async (markets) => {
                  const [latest, recent, trends] = await Promise.all([
                      marketLatestRows(db, filters, markets),
                      marketRecentSales(db, filters, markets, latestHour),
                      // A pairs page lists up to FORBIDDEN_PAGE_SIZE markets and shows no trend.
                      settings.layout === "pairs"
                          ? new Map<string, MarketPriceTrend>()
                          : marketRecentPrices(db, filters, markets, latestHour),
                  ]);
                  return latest.map((row) => ({
                      ...row,
                      recentSales: recent.get(marketRowKey(row, 0)) ?? {
                          hourly: Array<number>(RECENT_SALE_HOURS).fill(0),
                          daily: Array<number>(RECENT_SALE_DAYS).fill(0),
                      },
                      priceTrend:
                          trends.get(marketRowKey(row, 0)) ??
                          marketPriceTrendFromHours([], latestHour),
                  }));
              });
    const [rows, history, variants, exchangeResult, modRows] = await Promise.all([
        rowsPromise,
        historyPromise,
        variantsPromise,
        listed.length
            ? cachedExchangeValue(categoryCache, `category/${filters.category}`, async () => {
                  if (summarySeason) {
                      const ready = await readExchangeSummary(
                          db,
                          filters,
                          exchangeHour,
                          exchangeRevision(summarySeason),
                          filters.category,
                      );
                      if (ready) return ready.rows;
                  }
                  return marketExchange(
                      db,
                      filters,
                      exchangeHour,
                      listedMarkets,
                      selection
                          ? (_, itemId) => selection.exchange.includes(itemId)
                          : (item) =>
                                exchangeListed(filters) &&
                                exchangeMatch(item, filters.category, filters.q),
                  ).then(({ rows }) => rows);
              })
            : { value: [], status: "bypass" },
        modRowsPromise,
    ]);
    const exchange = exchangeResult.value;
    if (summarySeason)
        span.setAttributes({ "market.category_exchange_cache": exchangeResult.status });
    // Variants are priced at the season's latest rates, as list rows are.
    const priced = [...rows, ...variants];
    const rates = await marketChaosRates(
        db,
        filters,
        [
            ...history,
            ...priced.map(({ prices }) => ({ prices, salesPrices: null })),
            ...(modRows ?? []),
        ],
        [
            ...history.map((row) => row.hour),
            ...(priced.length ? [latestHour] : []),
            ...(modRows ?? []).map((row) => row.hour),
        ],
    );
    const toChaos = marketDisplayRate(rates, "chaos", latestHour);
    const game = marketGame(filters.realm);
    const historyUnit = MARKET_PRICE_CURRENCIES[game][0];
    const listCurrencies = priced.length
        ? new Set(["divine", ...priced.flatMap((row) => Object.keys(row.prices ?? {}))])
        : [];
    const exchangeRows = selection
        ? exchange.filter((row) => selection.exchange.includes(row.itemId))
        : exchangeMatches(exchange, filters);
    // With exchange rows on the page, their Chaos Orb price gives divine's chaos rate.
    const hasExchange = exchangeRows.length > 0;
    /** Chaos per unit of each listing currency on the page, at the season's latest hour. */
    const chaosRates = {
        ...Object.fromEntries(
            [...listCurrencies].flatMap((currency) => {
                if (hasExchange && currency === "divine") return [];
                const rate = toChaos(currency);
                return rate ? [[currency, rate] as const] : [];
            }),
        ),
        ...(hasExchange ? exchangeDivine(exchange) : {}),
    };
    /** Each price currency per exchange unit for the value display: stash rates, else the exchange's. */
    const priceRates = {
        ...marketExchangePriceRates(
            exchange.filter((row) => row.current),
            filters.realm,
        ),
        ...(priced.length ? marketPriceRates(rates, game, latestHour) : {}),
    };
    span.setAttributes({
        "market.rows": rows.length,
        "market.history_rows": history.length,
        "market.variants": variants.length,
    });
    return traceSpan("market.prepare_response", () => ({
        filters,
        seasons,
        season,
        rows: rows.slice(0, pageSize).map((row) => ({
            ...row,
            category: marketCategory(filters.realm, row.baseType, row.signatureKind, row.name),
            baseDescription: row.signatureKind === "base" ? baseDescription(row.baseType) : null,
        })),
        hasMore: rows.length > pageSize,
        variants,
        /** A crafting base market's item class, attributes and level requirement. */
        baseDescription:
            filters.item && filters.kind === "base" ? baseDescription(filters.item) : null,
        /** For a pool unique: each mod's value per mod count, in the display currency. */
        modValues:
            modRows &&
            modPoolValues(
                modRows.flatMap((row) => {
                    const mod = modPoolMod(row.signatureData);
                    if (!mod) return [];
                    const rate = marketDisplayRate(rates, filters.currency, row.hour);
                    const asks = row.current ? mergeMarketPrices(row.prices, rate) : null;
                    return [
                        {
                            ...mod,
                            signatureValue: row.signatureValue,
                            listings: row.current ? row.listingCount : 0,
                            ask: asks && marketProtectedAsk(asks),
                            medianAsk: asks?.median ?? null,
                            sales: row.likelySales,
                            salePrice: mergeMarketPrices(row.salesPrices, rate)?.median ?? null,
                        },
                    ];
                }),
            ),
        /** Exchange-traded items matching the category and search, on the first page only. */
        exchange: exchangeRows,
        exchangeUnit: MARKET_EXCHANGE_UNIT,
        chaosRates,
        priceRates,
        /** The currency `history` prices are in: the game's first price currency. */
        historyUnit,
        /** With an item, its spike-protected lowest ask's trend in the filters' currency. */
        priceTrend: filters.item
            ? marketPriceTrendFromHours(
                  history.map((row) => {
                      const asks = mergeMarketPrices(
                          row.prices,
                          marketDisplayRate(rates, filters.currency, row.hour),
                      );
                      return { hour: row.hour, price: asks && marketProtectedAsk(asks) };
                  }),
                  latestHour,
              )
            : null,
        history: history.map((row) => {
            const rate = marketDisplayRate(rates, historyUnit, row.hour);
            return {
                ...row,
                merged: mergeMarketPrices(row.prices, rate),
                mergedSales: mergeMarketPrices(row.salesPrices, rate),
                mergedDelisted: mergeMarketPrices(row.delistedPrices, rate),
                priceRates: marketPriceRates(rates, game, row.hour),
            };
        }),
    }));
}

/**
 * An item's markets, plus the markets of the same unique in the other identification state.
 * Unidentified uniques are keyed by their art (`unid:<icon>`) and named from identified copies.
 */
async function marketVariants(
    db: TDatabase,
    filters: MarketFilters,
    item: string,
    windowStart: number,
) {
    const game = stashGame(filters.realm);
    const market = tStashMarket[game];
    const hours = tStashMarketHour[game];
    // A mod pool unique's per-mod markets are valued on the item page, not listed as variants.
    const notModMarket = or(
        notInArray(market.signatureKind, [...MOD_POOL_KINDS]),
        eq(market.signatureValue, ""),
    );
    const scope = and(
        eq(market.realm, filters.realm),
        eq(market.league, filters.league),
        eq(market.tab, "merchant"),
        gte(hours.hour, windowStart),
        notModMarket,
    );
    const identities = await traceQuery(
        "market.variant_identities",
        db
            .selectDistinct({
                identified: market.identified,
                name: market.name,
                iconAsset: market.iconAsset,
            })
            .from(market)
            .innerJoin(hours, eq(hours.marketId, market.id))
            .where(and(scope, eq(market.itemKey, item), eq(market.frameType, 3))),
    );
    const names = new Set(identities.flatMap((row) => row.name ?? []));
    const counterparts = identities.flatMap((row) =>
        row.identified ? (row.iconAsset ? `unid:${row.iconAsset}` : []) : (row.name ?? []),
    );
    const period = db
        .select({
            marketId: market.id,
            itemKey: market.itemKey,
            name: market.name,
            baseType: market.baseType,
            frameType: market.frameType,
            identified: market.identified,
            corrupted: market.corrupted,
            signatureKind: market.signatureKind,
            signatureValue: market.signatureValue,
            links: market.links,
            signatureData: market.signatureData,
            periodSales: sql<number>`sum(${hours.likelySales})`.mapWith(Number).as("period_sales"),
            latestHour: sql<number>`max(${hours.hour})`.mapWith(Number).as("latest_hour"),
        })
        .from(market)
        .innerJoin(hours, eq(hours.marketId, market.id))
        .where(
            and(
                scope,
                inArray(market.itemKey, [...new Set([item, ...counterparts])]),
                // Replicas can share art with a unique. Keep the counterpart named for this item.
                or(eq(market.itemKey, item), inArray(market.name, [...names])),
            ),
        )
        .groupBy(market.id)
        .as("variant_period");
    const variants = await traceQuery(
        "market.variant_latest_rows",
        db
            .select({
                itemKey: period.itemKey,
                name: period.name,
                baseType: period.baseType,
                frameType: period.frameType,
                identified: period.identified,
                corrupted: period.corrupted,
                signatureKind: period.signatureKind,
                signatureValue: period.signatureValue,
                links: period.links,
                signatureData: period.signatureData,
                periodSales: period.periodSales,
                latestHour: period.latestHour,
                prices: hours.prices,
                listingCount: hours.listingCount,
            })
            .from(period)
            .innerJoin(
                hours,
                and(eq(hours.marketId, period.marketId), eq(hours.hour, period.latestHour)),
            )
            .orderBy(
                desc(period.periodSales),
                asc(period.corrupted),
                asc(period.signatureValue),
                asc(period.links),
            ),
    );
    return traceSpan("market.merge_variants", () => {
        const markets = Map.groupBy(variants, (row) => marketRowKey(row, 0));
        // Each market first merges its link counts (`links` null, as the list shows it), then lists
        // them separately when any copy has 5 or 6 links.
        const merged = [...markets.values()].flatMap((group) => {
            const latestHour = Math.max(...group.map((row) => row.latestHour));
            const current = group.filter((row) => row.latestHour === latestHour);
            const merged = {
                ...group[0]!,
                links: null,
                latestHour,
                periodSales: group.reduce((sum, row) => sum + row.periodSales, 0),
                listingCount: current.reduce((sum, row) => sum + row.listingCount, 0),
                prices:
                    current.length === 1
                        ? current[0]!.prices
                        : mergePriceSummaries(current.map((row) => row.prices)),
            };
            const linked = group.some((row) => row.links > 0);
            return [merged, ...(linked ? group : [])];
        });
        return withAnyVariants(merged);
    });
}

/**
 * A pool unique's per-mod markets: its latest listed hour's listings, marked `current`, and every
 * hour with likely sales. That hour is the item's own, since the season's can be a newer exchange
 * hour with no stash rows yet.
 */
async function modPoolRows(
    db: TDatabase,
    filters: MarketFilters,
    item: string,
    scope: SQL | undefined,
    windowStart: number,
) {
    const { market, daily } = marketTables(filters.realm);
    const [listed] = await traceQuery(
        "market.mod_pool_latest",
        db
            .select({
                hour: sql<number>`coalesce(max(${daily.listedHour}), max(${daily.latestHour}))`.mapWith(
                    Number,
                ),
            })
            .from(daily)
            .where(
                and(
                    eq(daily.realm, filters.realm),
                    eq(daily.league, filters.league),
                    gte(daily.day, windowStart),
                    merchantTab(daily),
                    eq(daily.itemKey, item),
                    eq(daily.identified, true),
                    eq(daily.corrupted, filters.corrupted === "true"),
                    eq(daily.signatureKind, filters.kind),
                ),
            ),
    );
    const latestHour = listed?.hour ?? 0;
    const rows = await traceQuery(
        "market.mod_pool",
        db
            .select({
                hour: market.hour,
                signatureValue: market.signatureValue,
                signatureData: market.signatureData,
                listingCount: market.listingCount,
                likelySales: market.likelySales,
                prices: market.prices,
                salesPrices: market.salesPrices,
            })
            .from(market)
            .where(
                and(
                    scope,
                    eq(market.itemKey, item),
                    eq(market.identified, true),
                    eq(market.corrupted, filters.corrupted === "true"),
                    eq(market.signatureKind, filters.kind),
                    ne(market.signatureValue, ""),
                    linksMatch(market, filters),
                    or(eq(market.hour, latestHour), gt(market.likelySales, 0)),
                ),
            ),
    );
    return rows.map((row) => ({ ...row, current: row.hour === latestHour }));
}

/**
 * Prefer the ongoing softcore challenge league. Older captures can predate the league calendar.
 */
export function activeFirst<T extends { league: string }>(
    seasons: T[],
    calendar: Awaited<ReturnType<typeof marketLeagueCalendar>>,
) {
    const tracked = seasons.filter((season) => marketLeagueTracked(season.league));
    const active = tracked.filter((s) => calendar.get(s.league)?.endedAt == null);
    const challenges = active.filter(({ league }) => {
        const row = calendar.get(league);
        return (
            !/^(?:Standard$|Early Access$|Hardcore\b|HC\b)|\b(?:Hardcore|HC)$/i.test(league) &&
            !row?.rules.includes("Hardcore") &&
            (!row?.startAt || row.startAt <= Date.now() / 1000) &&
            !/^(?:standard|permanent|event)$/i.test(row?.category ?? "")
        );
    });
    const preferred =
        challenges.sort(
            (a, b) =>
                (calendar.get(b.league)?.startAt ?? 0) - (calendar.get(a.league)?.startAt ?? 0),
        )[0] ?? active.find((s) => s.league === "Standard");
    return [
        ...(preferred ? [preferred] : []),
        ...active.filter((s) => s !== preferred),
        ...tracked.filter((s) => calendar.get(s.league)?.endedAt != null),
    ];
}

/**
 * Each league with stash listings, with its first and latest hours, newest first.
 * Reads the hour coverage rollup, so hourly rows moved out of the database keep their season.
 */
function marketStashSeasons(db: TDatabase, realm: string) {
    const { hourCoverage } = marketTables(realm);
    return traceQuery(
        "market.seasons",
        db
            .select({
                league: hourCoverage.league,
                firstHour: min(hourCoverage.hour),
                latestHour: max(hourCoverage.hour),
            })
            .from(hourCoverage)
            .where(and(eq(hourCoverage.stream, "uniques"), eq(hourCoverage.realm, realm)))
            .groupBy(hourCoverage.stream, hourCoverage.realm, hourCoverage.league)
            .orderBy(desc(max(hourCoverage.hour))),
    );
}

/** `marketExchangeSeasons` with leagues the league API still lists first. */
export async function activeExchangeSeasons(
    db: TDatabase,
    realm: string,
    latestHour: number,
    revisions?: Map<string, string>,
) {
    const [seasons, calendar] = await Promise.all([
        marketExchangeSeasons(db, realm, latestHour),
        marketLeagueCalendar(db, realm),
    ]);
    for (const season of seasons) revisions?.set(season.league, exchangeRevision(season));
    return activeFirst(seasons, calendar).map((season) => ({
        league: season.league,
        firstHour: Number(season.firstHour),
        latestHour: Number(season.latestHour),
    }));
}

function exchangeRevision(season: Awaited<ReturnType<typeof marketExchangeSeasons>>[number]) {
    return `v3/${season.firstHour}/${season.latestHour}/${season.rows}/${season.revision ?? 0}`;
}

/**
 * Each league with exchange snapshots by `latestHour`, with its first and latest hours,
 * newest first. Leagues sharing the latest hour put the most snapshots first.
 * Reads the hour coverage rollup: grouping the hourly table scans every snapshot of the realm.
 */
function marketExchangeSeasons(db: TDatabase, realm: string, latestHour: number) {
    const { hourCoverage } = marketTables(realm);
    return traceQuery(
        "market.exchange_seasons",
        db
            .select({
                league: hourCoverage.league,
                firstHour: min(hourCoverage.hour),
                latestHour: max(hourCoverage.hour),
                rows: sum(hourCoverage.rowCount),
                revision: sum(hourCoverage.revision),
            })
            .from(hourCoverage)
            .where(
                and(
                    eq(hourCoverage.stream, "currency"),
                    eq(hourCoverage.realm, realm),
                    lte(hourCoverage.hour, latestHour),
                ),
            )
            .groupBy(hourCoverage.stream, hourCoverage.realm, hourCoverage.league)
            .orderBy(desc(max(hourCoverage.hour)), desc(sum(hourCoverage.rowCount))),
    );
}

/** Exchange markets' daily totals with trades from `fromDay`, optionally of some markets only. */
function exchangeDaily(
    db: TDatabase,
    scope: { realm: string; league: string },
    fromDay: number,
    marketIds?: string[],
) {
    const { currencyDaily } = marketTables(scope.realm);
    return traceQuery(
        "market.exchange_daily",
        db
            .select({
                marketId: currencyDaily.marketId,
                day: currencyDaily.day,
                firstVolume: currencyDaily.firstVolume,
                secondVolume: currencyDaily.secondVolume,
                tradedHours: currencyDaily.tradedHours,
                latestHour: currencyDaily.latestHour,
            })
            .from(currencyDaily)
            .where(
                and(
                    eq(currencyDaily.realm, scope.realm),
                    eq(currencyDaily.league, scope.league),
                    gte(currencyDaily.day, fromDay),
                    gt(currencyDaily.firstVolume, 0),
                    marketIds ? inArray(currencyDaily.marketId, marketIds) : undefined,
                ),
            ),
    );
}

/** The first day of the exchange list's trailing days. */
function exchangeWindowStart(latestHour: number) {
    return utcDay(latestHour) - (MARKET_EXCHANGE_DAYS - 1) * 86400;
}

/**
 * Exchange rows the list shows, plus its display currencies for price conversion.
 */
async function marketExchange(
    db: TDatabase,
    scope: { realm: string; league: string },
    latestHour: number,
    markets: ExchangeMarket[],
    shown: (item: { name: string; category: string }, itemId: string) => boolean,
) {
    const listed = new Set(markets.flatMap((row) => row.marketId.split("|")));
    const describe = (itemId: string) => marketExchangeItem(scope.realm, itemId);
    const charted = new Set(
        [...listed].filter((itemId) => {
            const item = describe(itemId);
            return item !== undefined && shown(item, itemId);
        }),
    );
    // The shown items' markets and the exchange unit markets that convert them, before the latest hour.
    const recentIds = exchangeItemMarkets(
        markets.map((row) => row.marketId.split("|")),
        [...charted],
        marketPriceCurrencyIds(scope.realm),
    );
    const [latest, days, earlier] = await Promise.all([
        exchangeSnapshots(db, scope, [latestHour, latestHour]),
        exchangeDaily(db, scope, exchangeWindowStart(latestHour)),
        recentIds.length
            ? exchangeSnapshots(
                  db,
                  scope,
                  [latestHour - (MARKET_TREND_HOURS - 1) * 3600, latestHour - 3600],
                  recentIds,
                  "market.exchange_recent",
              )
            : [],
    ]);
    return traceSpan("market.aggregate_exchange_list", () => {
        const snapshots = [...earlier, ...latest];
        const past = days.filter((row) => row.day <= latestHour);
        const volumes = marketExchangeRecentVolume(snapshots, past, latestHour, charted);
        const currencies = new Set(marketPriceCurrencyIds(scope.realm));
        const output = [...listed].filter((id) => charted.has(id) || currencies.has(id));
        // A trade in the latest hour is also listed when the directory hasn't caught up.
        const unlisted = new Set<string>();
        for (const snapshot of latest) {
            const ids = snapshot.marketId.split("|");
            if (ids.length === 2 && ids.every((id) => snapshot.volumeTraded?.[id]))
                for (const id of ids) if (!listed.has(id)) unlisted.add(id);
        }
        for (const id of unlisted) {
            const item = describe(id);
            if (item && (currencies.has(id) || shown(item, id))) output.push(id);
        }
        const rows = marketExchangeRows(
            snapshots,
            past,
            latestHour,
            describe,
            output,
            Math.min(...markets.map((row) => row.firstHour)),
            marketGame(scope.realm),
            "listed",
        ).map((row) => ({
            ...row,
            recentVolume: volumes.get(row.itemId) ?? marketExchangeNoRecentVolume(),
        }));
        return {
            rows,
            orbRates: poe2OrbRates(scope.league, latestHour, scope.realm === "poe2" ? latest : []),
        };
    });
}

function summaryScope(scope: { realm: string; league: string }, hour: number, revision: string) {
    return and(
        eq(summary.realm, scope.realm),
        eq(summary.league, scope.league),
        eq(summary.hour, hour),
        eq(summary.revision, revision),
    );
}

async function readExchangeSummary(
    db: TDatabase,
    scope: { realm: string; league: string },
    hour: number,
    revision: string,
    category: string,
) {
    const [stored] = await traceQuery(
        "market.exchange_summary",
        db
            .select({ payload: summary.payload })
            .from(summary)
            .where(and(summaryScope(scope, hour, revision), eq(summary.category, category))),
    );
    return stored?.payload;
}

/** Compute all categories together once per complete league digest, including its conversion rates. */
export async function refreshExchangeSummaries(
    db: TDatabase,
    realm: string,
    hour: number,
    leagues: string[],
) {
    if (!leagues.length) return;
    const seasons = await marketExchangeSeasons(db, realm, hour);
    for (const season of seasons) {
        if (!leagues.includes(season.league) || Number(season.latestHour) !== hour) continue;
        const scope = { realm, league: season.league };
        const revision = exchangeRevision(season);
        const [ready] = await db
            .select({ category: summary.category })
            .from(summary)
            .where(summaryScope(scope, hour, revision))
            .limit(1);
        if (ready) continue;
        const markets = await marketExchangeMarkets(db, scope, hour);
        if (!markets.length) continue;
        const { rows, orbRates } = await marketExchange(db, scope, hour, markets, () => true);
        const currencies = new Set(marketPriceCurrencyIds(realm));
        const display = rows.filter((row) => currencies.has(row.itemId));
        const categories = Map.groupBy(rows, (row) => row.category);
        const docs = Array.from(categories, ([category, items]) => ({
            ...scope,
            category,
            hour,
            revision,
            payload: {
                rows: items.concat(display.filter((row) => row.category !== category)),
                orbRates,
            },
        }));
        if (docs.length)
            await db
                .insert(summary)
                .values(docs)
                .onDuplicateKeyUpdate({
                    set: {
                        hour: sql`values(${summary.hour})`,
                        revision: sql`values(${summary.revision})`,
                        payload: sql`values(${summary.payload})`,
                    },
                });
    }
}

// Exchange rows need a divine rate even on pages without stash listings. Stash prices convert
// only at a divine rate from the latest hour, not from an earlier day.
function exchangeDivine(rows: MarketExchangeRow[]): Record<string, number> {
    const chaos = rows.find((row) => row.itemId === CHAOS && row.current)?.price;
    return chaos ? { divine: 1 / chaos } : {};
}

/** Pairs whose hourly history an exchange item page reads, besides its chaos, divine and exalted pairs. */
const EXCHANGE_HISTORY_PAIRS = 8;

/** Include core conversions, plus non-core quote conversions for the detail pairs table. */
function exchangeItemMarkets(
    markets: string[][],
    itemIds: string[],
    priced: string[],
    history = false,
) {
    const core = new Set(priced);
    // A counterpart converts through its Divine Orb pair or its pair with the second price currency.
    const converters = priced.slice(0, 2);
    const items = new Set(itemIds);
    const own = (ids: string[]) => ids.some((id) => items.has(id));
    const counterparts = history
        ? new Set(markets.flatMap((ids) => (own(ids) ? ids : [])))
        : undefined;
    return markets
        .filter(
            (ids) =>
                own(ids) ||
                ids.every((id) => core.has(id)) ||
                (counterparts &&
                    converters.some((id) => ids.includes(id)) &&
                    ids.some((id) => !core.has(id) && counterparts.has(id))),
        )
        .map((ids) => ids.join("|"));
}

/**
 * Prices of some exchange items in Divine Orbs: the last 24 completed hours' rate with recent
 * hours weighted more (`marketExchangeRecentPrices`), or else, as the market list gives it, the
 * newest of the last MARKET_EXCHANGE_DAYS days that traded. `latestPrice` is the market list's
 * latest-hour price, null when the item did not trade in that hour. Items without a usable path
 * are left out. With `quoteId`, each price is divided by that item's, which states it in that
 * item; nothing is priced when the quote has no price.
 */
export function getMarketExchangePrices(
    db: TDatabase,
    input: {
        realm: string;
        league: string;
        itemIds: string[];
        includeVolume?: boolean;
        quoteId?: string;
    },
) {
    return traceSpan("market.exchange_prices", async () => {
        const latestHour = marketObservationRange().latestHour;
        const scope = { realm: input.realm, league: input.league };
        const game = marketGame(input.realm);
        const requested =
            input.quoteId === undefined
                ? input.itemIds
                : [...new Set([...input.itemIds, input.quoteId])];
        const markets = (await marketExchangeMarkets(db, scope, latestHour)).map((row) =>
            row.marketId.split("|"),
        );
        const marketIds = exchangeItemMarkets(
            markets,
            requested,
            marketPriceCurrencyIds(input.realm),
        );
        const [snapshots, days] = marketIds.length
            ? await Promise.all([
                  exchangeSnapshots(
                      db,
                      scope,
                      [latestHour - (MARKET_EXCHANGE_RECENT_HOURS - 1) * 3600, latestHour],
                      marketIds,
                      "market.exchange_recent",
                  ),
                  exchangeDaily(db, scope, exchangeWindowStart(latestHour), marketIds),
              ])
            : [[], []];
        const past = days.filter((row) => row.day <= latestHour);
        const { rows, recent, units } = traceSpan("market.exchange_price_rows", () => {
            const rows = marketExchangeRows(
                snapshots.filter((snapshot) => snapshot.hour === latestHour),
                past,
                latestHour,
                (itemId) => marketExchangeItem(input.realm, itemId),
                requested,
                0,
                game,
            );
            const itemIds = rows.map((row) => row.itemId);
            return {
                rows,
                recent: marketExchangeRecentPrices(snapshots, past, latestHour, itemIds, game),
                units: input.includeVolume
                    ? marketExchangeRecentVolume(snapshots, [], latestHour, itemIds)
                    : null,
            };
        });
        const prices = new Map<
            string,
            { price: number; latestPrice: number | null; hour: number; units24h?: number }
        >();
        for (const row of rows) {
            const price = recent.get(row.itemId) ?? row.price;
            if (price === null || row.hour === null) continue;
            const traded = units?.get(row.itemId)?.hourly;
            prices.set(row.itemId, {
                price,
                latestPrice: row.current ? row.price : null,
                hour: row.hour,
                ...(traded && { units24h: traded.reduce((total, value) => total + value, 0) }),
            });
        }
        if (input.quoteId !== undefined) {
            const quote = prices.get(input.quoteId);
            if (!quote) prices.clear();
            const { price: rate = 1, latestPrice: latestRate = null } = quote ?? {};
            for (const entry of prices.values()) {
                entry.price /= rate;
                entry.latestPrice =
                    entry.latestPrice !== null && latestRate
                        ? entry.latestPrice / latestRate
                        : null;
            }
        }
        return { latestHour, prices };
    });
}

/** Public leagues with exchange snapshots, active leagues first, then the most recently traded. */
export async function getMarketExchangeLeagues(db: TDatabase, realm: string) {
    const seasons = await activeExchangeSeasons(db, realm, marketObservationRange().latestHour);
    return seasons.map((season) => season.league);
}

async function exchangePricingInputs(
    db: TDatabase,
    scope: { realm: string; league: string },
    hour: number,
    marketIds: string[],
) {
    const book: PriceBook = Object.fromEntries(
        marketIds.map((id) => [id, { hours: [], days: [] }]),
    );
    if (!marketIds.length) return book;
    const { currencyDaily: daily } = marketTables(scope.realm);
    const [hours, days] = await Promise.all([
        exchangeSnapshotGroups(
            db,
            scope,
            [hour - (MARKET_TREND_HOURS - 1) * 3600, hour],
            marketIds,
            "market.exchange_recent",
        ),
        traceQuery(
            "market.exchange_daily",
            db
                .select({
                    marketId: daily.marketId,
                    days: sql<
                        ExchangeDay[]
                    >`json_arrayagg(json_array(${daily.day}, ${daily.firstVolume}, ${daily.secondVolume}, ${daily.tradedHours}, ${daily.latestHour}))`.mapWith(
                        (value: string | ExchangeDay[]) =>
                            typeof value === "string"
                                ? (JSON.parse(value) as ExchangeDay[])
                                : value,
                    ),
                })
                .from(daily)
                .where(
                    and(
                        eq(daily.realm, scope.realm),
                        eq(daily.league, scope.league),
                        gte(daily.day, exchangeWindowStart(hour)),
                        lte(daily.day, hour),
                        gt(daily.firstVolume, 0),
                        inArray(daily.marketId, marketIds),
                    ),
                )
                .groupBy(daily.marketId),
        ),
    ]);
    for (const row of hours) book[row.marketId]!.hours = row.hours;
    for (const row of days) book[row.marketId]!.days = row.days;
    return book;
}

async function exchangeHistoryVolumes(
    db: TDatabase,
    scope: { realm: string; league: string },
    itemId: string,
    markets: string[],
    fromDay: number,
    latestHour: number,
) {
    const { currencyDaily: daily } = marketTables(scope.realm);
    const volume = sql<number>`cast(sum(if(binary substring_index(${daily.marketId}, '|', 1) = binary ${itemId}, ${daily.firstVolume}, ${daily.secondVolume})) as double)`;
    const ranked = db
        .select({
            marketId: daily.marketId,
            volume: volume.as("item_volume"),
            rank: sql<number>`rank() over (order by ${volume} desc)`.as("volume_rank"),
        })
        .from(daily)
        .where(
            and(
                eq(daily.realm, scope.realm),
                eq(daily.league, scope.league),
                gte(daily.day, fromDay),
                lte(daily.day, latestHour),
                gt(daily.firstVolume, 0),
                inArray(daily.marketId, markets),
            ),
        )
        .groupBy(daily.marketId)
        .as("ranked_pairs");
    // Include ties at the cutoff so the original market order still breaks them.
    const rows = await traceQuery(
        "market.exchange_pair_volumes",
        db
            .select({ marketId: ranked.marketId, volume: ranked.volume })
            .from(ranked)
            .where(lte(ranked.rank, EXCHANGE_HISTORY_PAIRS)),
    );
    return new Map(rows.map((row) => [row.marketId, Number(row.volume)]));
}

/**
 * One exchange item: its list row (latest-hour or newest-day price, trend, volume and most
 * traded pair) and its hourly history over the period, priced in the realm's exchange unit. The
 * history reads the item's most traded pairs (always its chaos, divine and exalted pairs) and the
 * exchange unit's markets that convert them.
 */
export function getMarketExchangeItem(db: TDatabase, input: MarketExchangeItemInput) {
    return traceSpan("market.exchange_item", async (span) => {
        span.setAttributes({ "market.realm": input.realm, "market.days": input.days });
        const latestHour = marketObservationRange().latestHour;
        const revisions = new Map<string, string>();
        const seasons = await activeExchangeSeasons(db, input.realm, latestHour, revisions);
        const league = input.league || seasons[0]?.league || "";
        const scope = { realm: input.realm, league };
        const cache = await exchangePricingCache(
            db,
            input.realm,
            league,
            latestHour,
            revisions.get(league),
        );
        const game = marketGame(input.realm);
        const describe = (itemId: string) => marketExchangeItem(input.realm, itemId);
        const { value: listed, status: marketCache } = await cachedExchangeValue(
            cache,
            "markets",
            async () => (league ? marketExchangeMarkets(db, scope, latestHour) : []),
        );
        const markets = listed.map((row) => row.marketId.split("|"));
        const priced = marketPriceCurrencyIds(input.realm);
        const marketIds = exchangeItemMarkets(markets, [input.itemId], priced);
        const historyStart = latestHour - Number(input.days) * 86400 + 3600;
        const { value: pricing, status: priceCache } = await cachedExchangeValue(
            describe(input.itemId) && listed.length ? cache : undefined,
            `item/${input.itemId}`,
            async () => {
                const commonIds = cache ? exchangeItemMarkets(markets, [], priced) : [];
                const inputs = await exchangePricingBook(
                    cache,
                    listed.map((row) => row.marketId),
                    marketIds,
                    commonIds,
                    marketCache === "hit",
                    (ids) => exchangePricingInputs(db, scope, latestHour, ids),
                );
                const { snapshots, days } = expandPricingInputs(inputs.book, {
                    realm: input.realm,
                    league,
                });
                span.setAttributes({
                    "market.anchor_cache": inputs.anchorCache,
                    "market.price_input_cached_markets": inputs.cachedMarkets,
                    "market.price_input_read_markets": inputs.readMarkets,
                    "market.recent_snapshots": snapshots.length,
                    "market.daily_rows": days.length,
                });
                const rows = traceSpan("market.exchange_price_rows", () =>
                    marketExchangeRows(
                        snapshots,
                        days,
                        latestHour,
                        describe,
                        [...new Set([input.itemId, ...priced])],
                        Math.min(...listed.map((row) => row.firstHour)),
                        game,
                        "listed",
                        input.itemId,
                    ),
                );
                return {
                    item: rows.find((row) => row.itemId === input.itemId) ?? null,
                    priceRates: marketExchangePriceRates(rows, input.realm),
                };
            },
        );
        const { value: history, status: historyCache } = await cachedExchangeValue(
            describe(input.itemId) && listed.length ? cache : undefined,
            `history/${input.days}/${input.itemId}`,
            async () => {
                const historyIds = await traceSpan(
                    "market.exchange_select_history_pairs",
                    async () => {
                        const always = [...priced, exchangeCurrencyId("exalted")!].filter(
                            (id) => id !== input.itemId,
                        );
                        const own = markets.filter((ids) => ids.includes(input.itemId));
                        const anchored = own.filter((ids) => always.some((id) => ids.includes(id)));
                        const others = own
                            .filter((ids) => !always.some((id) => ids.includes(id)))
                            .map((ids) => ids.join("|"));
                        if (others.length > EXCHANGE_HISTORY_PAIRS) {
                            const units = await exchangeHistoryVolumes(
                                db,
                                scope,
                                input.itemId,
                                others,
                                Math.min(utcDay(historyStart), exchangeWindowStart(latestHour)),
                                latestHour,
                            );
                            others.sort((a, b) => (units.get(b) ?? 0) - (units.get(a) ?? 0));
                        }
                        const kept = [
                            ...anchored,
                            ...others.slice(0, EXCHANGE_HISTORY_PAIRS).map((id) => id.split("|")),
                        ];
                        return exchangeItemMarkets(
                            [...kept, ...markets.filter((ids) => !ids.includes(input.itemId))],
                            [input.itemId],
                            priced,
                            true,
                        );
                    },
                );
                const snapshots = historyIds.length
                    ? await exchangeSnapshots(db, scope, [historyStart, latestHour], historyIds)
                    : [];
                const chart = traceSpan("market.exchange_build_history", (span) => {
                    const chart = marketExchangeHistory(snapshots, input.itemId, describe, game);
                    span.setAttributes({
                        "market.snapshots": snapshots.length,
                        "market.price_points": chart.prices.length,
                        "market.pairs": chart.pairs.length,
                    });
                    return chart;
                });
                return { chart, marketCount: historyIds.length };
            },
        );
        span.setAttributes({
            "market.listed_markets": listed.length,
            "market.price_markets": marketIds.length,
            "market.history_markets": history.marketCount,
            "market.history_cache": historyCache,
            "market.price_cache": priceCache,
        });
        return {
            realm: input.realm,
            league,
            seasons,
            latestHour,
            historyStart,
            unit: MARKET_EXCHANGE_UNIT,
            ...pricing,
            history: history.chart,
        };
    });
}

/**
 * The PoE 2 market: every item on the season's exchange markets, priced in exalted, matching the
 * category and search, dearest first. An empty league prefers the active softcore challenge.
 */
export function getPoe2MarketExchange(db: TDatabase, input: Poe2MarketFilters) {
    return traceSpan("market.poe2_exchange", async (span) => {
        const realm = "poe2";
        const latestHour = marketObservationRange().latestHour;
        const revisions = new Map<string, string>();
        const seasons = await activeExchangeSeasons(db, realm, latestHour, revisions);
        const filters = { ...input, league: input.league || seasons[0]?.league || "" };
        const season = seasons.find((entry) => entry.league === filters.league);
        const scope = { realm, league: filters.league };
        const revision = season ? revisions.get(filters.league) : undefined;
        const cache = filters.q
            ? undefined
            : await exchangePricingCache(db, realm, filters.league, latestHour, revision);
        const {
            value: { rows, orbRates },
            status,
        } = await cachedExchangeValue(cache, `poe2-category/${filters.category}`, async () => {
            if (revision && filters.category !== "all") {
                const ready = await readExchangeSummary(
                    db,
                    scope,
                    latestHour,
                    revision,
                    filters.category,
                );
                if (ready) return ready;
            }
            const markets = season
                ? (
                      await cachedExchangeValue(cache, "markets", () =>
                          marketExchangeMarkets(db, scope, latestHour),
                      )
                  ).value
                : [];
            return markets.length
                ? marketExchange(db, scope, latestHour, markets, (item) =>
                      exchangeMatch(item, filters.category, filters.q),
                  )
                : { rows: [], orbRates: poe2OrbRates(filters.league, latestHour, []) };
        });
        const matches = exchangeSearch(rows, filters.category, filters.q);
        span.setAttributes({
            "market.category_exchange_cache": status,
            "market.league": filters.league,
            "market.category": filters.category,
            "market.search": Boolean(filters.q),
            "market.exchange_rows": matches.length,
        });
        return {
            filters,
            seasons,
            season,
            unit: MARKET_EXCHANGE_UNIT,
            priceRates: marketExchangePriceRates(rows, realm),
            orbRates,
            rows: matches,
            uniqueItems: searchPoe2Uniques(filters.q),
        };
    });
}

/** The change from the first to the last of some rates, as a fraction; null under two rates. */
function rateChange(rates: number[]) {
    if (rates.length < 2) return null;
    return rates.at(-1)! / rates[0]! - 1;
}

/** Each watched pair's newest rate in the last MARKET_EXCHANGE_DAYS days, and its changes. */
async function watchPairRates(
    db: TDatabase,
    scope: { realm: string; league: string },
    latestHour: number,
    markets: ExchangeMarket[],
    pairs: { itemId: string; quoteId: string }[],
): Promise<WatchPairRate[]> {
    if (!pairs.length) return [];
    const marketOf = (pair: { itemId: string; quoteId: string }) =>
        markets.find(({ marketId }) => {
            const ids = marketId.split("|");
            return ids.length === 2 && ids.includes(pair.itemId) && ids.includes(pair.quoteId);
        })?.marketId;
    const marketIds = [...new Set(pairs.flatMap((pair) => marketOf(pair) ?? []))];
    const snapshots = marketIds.length
        ? await exchangeSnapshots(
              db,
              scope,
              [latestHour - (MARKET_EXCHANGE_DAYS * 24 - 1) * 3600, latestHour],
              marketIds,
              "market.watch_pairs",
          )
        : [];
    const describe = (itemId: string) => marketExchangeItem(scope.realm, itemId);
    const game = marketGame(scope.realm);
    const histories = new Map<string, ReturnType<typeof marketExchangeHistory>["pairs"]>();
    return traceSpan("market.watch_pair_rates", () =>
        pairs.map(({ itemId, quoteId }) => {
            let history = histories.get(itemId);
            if (!history) {
                const own = snapshots.filter((row) => row.marketId.split("|").includes(itemId));
                history = marketExchangeHistory(own, itemId, describe, game).pairs;
                histories.set(itemId, history);
            }
            const hours = history.find((pair) => pair.quoteId === quoteId)?.hours ?? [];
            const day = hours.filter((point) => point.hour > latestHour - 86400);
            const last = hours.at(-1);
            return {
                itemId,
                quoteId,
                name: describe(itemId)?.name ?? itemId,
                quoteName: describe(quoteId)?.name ?? quoteId,
                rate: last?.rate ?? null,
                hour: last?.hour ?? null,
                current: last?.hour === latestHour,
                change24h: rateChange(day.map((point) => point.rate)),
                change7d: rateChange(hours.map((point) => point.rate)),
                units24h: day.reduce((total, point) => total + point.units, 0),
            };
        }),
    );
}

/**
 * Prices of watched markets in one season: PoE 1 stash markets as the market list prices them,
 * exchange items as its exchange rows do, and pairs from their hourly rates. PoE 2 has no stash
 * markets, so its stash entries are left out. An empty league reads the latest season.
 */
export function getWatchListMarkets(db: TDatabase, input: WatchListPricesInput) {
    return traceSpan("market.watch_lists", async (span) => {
        const stash = input.entries.flatMap((entry) => (entry.kind === "stash" ? [entry] : []));
        const exchangeIds = [
            ...new Set(
                input.entries.flatMap((entry) => (entry.kind === "exchange" ? [entry.itemId] : [])),
            ),
        ];
        const pairs = input.entries.flatMap((entry) => (entry.kind === "pair" ? [entry] : []));
        span.setAttributes({
            "market.realm": input.realm,
            "market.watch_stash": stash.length,
            "market.watch_exchange": exchangeIds.length,
            "market.watch_pairs": pairs.length,
        });
        const latestHour = marketObservationRange().latestHour;
        const exchangeUnit = MARKET_EXCHANGE_UNIT;
        if (input.realm === "poe2") {
            const seasons = await activeExchangeSeasons(db, input.realm, latestHour);
            const league = input.league || seasons[0]?.league || "";
            const scope = { realm: input.realm, league };
            const markets = league ? await marketExchangeMarkets(db, scope, latestHour) : [];
            const [rows, pairRates] = await Promise.all([
                markets.length && exchangeIds.length
                    ? marketExchange(db, scope, latestHour, markets, (_, itemId) =>
                          exchangeIds.includes(itemId),
                      ).then(({ rows }) => rows)
                    : [],
                watchPairRates(db, scope, latestHour, markets, pairs),
            ]);
            return {
                league,
                seasons,
                latestHour,
                exchangeUnit,
                exchange: rows.filter((row) => exchangeIds.includes(row.itemId)),
                stash: [],
                pairs: pairRates,
                chaosRates: {},
                priceRates: marketExchangePriceRates(rows, input.realm),
            };
        }
        const filters = marketFiltersSchema.parse({
            realm: input.realm,
            league: input.league,
            days: input.days,
            currency: input.currency,
            category: "all",
            identification: "all",
            corruption: "all",
        });
        const data = await getMarketData(db, filters, "list", {
            markets: stash,
            exchange: exchangeIds,
        });
        const scope = { realm: input.realm, league: data.filters.league };
        const markets =
            pairs.length && scope.league
                ? await marketExchangeMarkets(db, scope, latestHour, "market.watch_pair_markets")
                : [];
        return {
            league: data.filters.league,
            seasons: data.seasons,
            latestHour,
            exchangeUnit,
            exchange: data.exchange,
            stash: data.rows,
            pairs: await watchPairRates(db, scope, latestHour, markets, pairs),
            chaosRates: data.chaosRates,
            priceRates: data.priceRates,
        };
    });
}

type ExchangeMarket = { marketId: string; firstHour: number };

/** Every exchange market of a league observed by `latestHour`, with its first hour. */
function marketExchangeMarkets(
    db: TDatabase,
    scope: { realm: string; league: string },
    latestHour: number,
    label = "market.exchange_markets",
): Promise<ExchangeMarket[]> {
    const { currencyMarket } = marketTables(scope.realm);
    return traceQuery(
        label,
        db
            .select({ marketId: currencyMarket.marketId, firstHour: currencyMarket.firstHour })
            .from(currencyMarket)
            .where(
                and(
                    eq(currencyMarket.realm, scope.realm),
                    eq(currencyMarket.league, scope.league),
                    lte(currencyMarket.firstHour, latestHour),
                ),
            ),
    );
}

/** Whether the market list shows exchange items, which it does on its first page only. */
function exchangeListed(filters: MarketFilters) {
    return !(
        filters.page > 1 ||
        filters.identification === "false" ||
        filters.corruption === "true"
    );
}

function exchangeMatches<Row extends MarketExchangeRow>(rows: Row[], filters: MarketFilters) {
    if (!exchangeListed(filters)) return [];
    return exchangeSearch(rows, filters.category, filters.q);
}

/** Whether an exchange item is in the category and its name contains `q`. */
function exchangeMatch(item: { name: string; category: string }, category: string, q: string) {
    return (
        (category === "all" || item.category === category) &&
        (!q || item.name.toLowerCase().includes(q.toLowerCase()))
    );
}

/** Rows in the category whose name contains `q`, dearest first. */
function exchangeSearch<Row extends MarketExchangeRow>(rows: Row[], category: string, q: string) {
    return rows
        .filter((row) => exchangeMatch(row, category, q))
        .sort(
            (a, b) =>
                (b.price ?? Number.NEGATIVE_INFINITY) - (a.price ?? Number.NEGATIVE_INFINITY) ||
                a.name.localeCompare(b.name),
        );
}

function between(column: SQLWrapper, min: number | undefined, max: number | undefined) {
    return [
        ...(min === undefined ? [] : [gte(column, min)]),
        ...(max === undefined ? [] : [lte(column, max)]),
    ];
}

function aggregateOrder(order: MarketOrder, periodSales: SQLWrapper, latestHour: SQLWrapper) {
    if (order === "sales") return [desc(periodSales)];
    if (order === "sales-asc") return [asc(periodSales)];
    if (order === "newest") return [desc(latestHour)];
    if (order === "oldest") return [asc(latestHour)];
    return [];
}

/** Chaos per unit of the selected currency at the hour, to state locked chaos prices in it. */
async function marketDisplayCurrencyRate(
    db: TDatabase,
    filters: Pick<MarketFilters, "realm" | "league" | "currency">,
    hour: number,
) {
    const rates = await marketChaosRates(db, filters, [], [hour]);
    return marketDisplayRate(rates, "chaos", hour)(filters.currency);
}

async function marketChaosRates(
    db: TDatabase,
    filters: Pick<MarketFilters, "realm" | "league" | "currency">,
    observations: (Pick<TStashUniqueHourlyS, "prices" | "salesPrices"> &
        Partial<Pick<TStashUniqueHourlyS, "delistedPrices">>)[],
    hours: number[],
) {
    if (!hours.length) return new Map<number, Map<string, number>>();
    const currencies = [
        ...new Set([
            filters.currency,
            "divine",
            ...MARKET_PRICE_CURRENCIES[marketGame(filters.realm)],
            ...observations.flatMap((row) => [
                ...Object.keys(row.prices ?? {}),
                ...Object.keys(row.salesPrices ?? {}),
                ...Object.keys(row.delistedPrices ?? {}),
            ]),
        ]),
    ];
    const snapshots = await traceQuery(
        "market.rates",
        marketRateSnapshots(db, filters, currencies, hours),
        { "market.currencies": currencies.length },
    );
    return traceSpan("market.calculate_rates", () =>
        chaosRatesByHour(
            snapshots.map((row) => exchangeSnapshotSchema.parse(row)),
            currencies,
        ),
    );
}
