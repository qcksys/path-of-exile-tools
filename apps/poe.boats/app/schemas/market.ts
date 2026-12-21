import { z } from "zod";
import {
    MARKET_CATEGORIES,
    type MarketCategory,
    type MarketExchangeCategory,
    POE2_EXCHANGE_CATEGORIES,
    type Poe2ExchangeCategory,
} from "~/lib/market-categories";
import { MARKET_EXCHANGE_UNIT } from "~/lib/market-exchange";
import { MARKET_AXES, MARKET_AXIS_SCHEMAS, marketSettings } from "~/lib/market-kinds";

export const marketCategorySchema = z.enum(
    Object.keys(MARKET_CATEGORIES) as [MarketCategory, ...MarketCategory[]],
);
/** The web list has no all-items page; `category: "all"` (API and MCP only) links here. */
export const MARKET_DEFAULT_CATEGORY = "currency" satisfies MarketCategory;
export const MARKET_ORDERS = {
    sales: "Most likely sales",
    "sales-asc": "Fewest likely sales",
    "name-asc": "Name: A–Z",
    "name-desc": "Name: Z–A",
    newest: "Recently observed",
    oldest: "Least recently observed",
    "price-asc": "Price: low to high",
    "price-desc": "Price: high to low",
    "change-asc": "Largest price falls",
    "change-desc": "Largest price rises",
    "listings-desc": "Most listings",
    "listings-asc": "Fewest listings",
    "sellers-desc": "Most sellers",
    "sellers-asc": "Fewest sellers",
} as const;
export type MarketOrder = keyof typeof MARKET_ORDERS;

/** The `order` each sortable market table column applies in each direction. */
export const MARKET_SORT_COLUMNS = {
    item: { asc: "name-asc", desc: "name-desc" },
    price: { asc: "price-asc", desc: "price-desc" },
    change: { asc: "change-asc", desc: "change-desc" },
    listings: { asc: "listings-asc", desc: "listings-desc" },
    sellers: { asc: "sellers-asc", desc: "sellers-desc" },
    sales: { asc: "sales-asc", desc: "sales" },
    observed: { asc: "oldest", desc: "newest" },
} as const satisfies Record<string, Record<"asc" | "desc", MarketOrder>>;
export type MarketSortColumn = keyof typeof MARKET_SORT_COLUMNS;

/** The URL params holding each range-filtered market table column's bounds. */
export const MARKET_RANGE_COLUMNS = {
    price: ["priceMin", "priceMax"],
    change: ["changeMin", "changeMax"],
    listings: ["listingsMin", "listingsMax"],
    sellers: ["sellersMin", "sellersMax"],
    sales: ["salesMin", "salesMax"],
} as const;
export type MarketRangeColumn = keyof typeof MARKET_RANGE_COLUMNS;
type MarketRangeParam = (typeof MARKET_RANGE_COLUMNS)[MarketRangeColumn][number];
export const MARKET_RANGE_PARAMS = Object.values(MARKET_RANGE_COLUMNS).flat() as MarketRangeParam[];

const rangeBound = z.coerce.number().nonnegative().max(1e12).optional();

/** The realms the market offers; `poe2` links redirect to the PoE 2 market. */
export const MARKET_REALMS = { pc: "PC", xbox: "Xbox", sony: "PlayStation" } as const;
export const MARKET_PERIODS = {
    "7": "Last 7 days",
    "30": "Last 30 days",
    "90": "Last 90 days",
} as const;

export const marketFiltersSchema = z.object({
    realm: z.enum(["pc", "poe2", "xbox", "sony"]).default("pc"),
    league: z.string().max(100).default(""),
    q: z.string().max(100).default(""),
    days: z.enum(["7", "30", "90"]).default("7"),
    page: z.coerce.number().int().min(1).max(10000).default(1),
    category: marketCategorySchema.or(z.literal("all")).default("all"),
    order: z.enum(Object.keys(MARKET_ORDERS) as [MarketOrder, ...MarketOrder[]]).default("sales"),
    changeWindow: z.enum(["24h", "3d", "7d"]).default("3d"),
    identification: z.enum(["all", "true", "false"]).default("all"),
    /**
     * Omitted, unique equipment and Forbidden jewel categories search uncorrupted markets and
     * others any corruption.
     */
    corruption: z.enum(["all", "true", "false"]).optional(),
    ...MARKET_AXIS_SCHEMAS,
    item: z.string().max(255).optional(),
    identified: z.enum(["true", "false"]).default("true"),
    corrupted: z.enum(["true", "false"]).default("false"),
    kind: z.string().max(32).default(""),
    value: z.string().max(255).default(""),
    /** An item page's linked-socket market (0 for under 5 links); omitted, every link count merges. */
    links: z.enum(["0", "5", "6"]).optional(),
    currency: z.string().max(40).default("divine"),
    ...(Object.fromEntries(MARKET_RANGE_PARAMS.map((param) => [param, rangeBound])) as Record<
        MarketRangeParam,
        typeof rangeBound
    >),
    changeMin: z.coerce
        .number()
        .min(-100)
        .max(1e12)
        .optional()
        .describe("Minimum price change in percent in changeWindow"),
    changeMax: z.coerce
        .number()
        .min(-100)
        .max(1e12)
        .optional()
        .describe("Maximum price change in percent in changeWindow"),
});

export type MarketFilters = z.infer<typeof marketFiltersSchema>;

/**
 * The corruption a search filters by: its own choice, or its category's default. Categories
 * whose markets do not split by corruption match any. Forbidden jewels default to any: every
 * listed one is corrupted.
 */
export function marketCorruption({
    category,
    corruption,
}: Pick<MarketFilters, "category" | "corruption">) {
    const settings = marketSettings(category);
    if (!settings.corruption) return "all";
    return corruption ?? settings.defaultCorruption;
}

export type MarketMapBandFilter =
    | "mapMods"
    | "mapAtlasDrops"
    | "mapDelirium"
    | "mapContent"
    | "mapInfluence";

/**
 * What an item page's variant table narrows by. Its loader ignores these, so changing them only
 * filters the variants already loaded; the list reads them on the way back (from page 1).
 */
const marketItemViewFiltersSchema = marketFiltersSchema.pick({
    page: true,
    identification: true,
    corruption: true,
    mapMods: true,
    mapAtlasDrops: true,
    mapDelirium: true,
    mapContent: true,
    mapInfluence: true,
});
export const MARKET_ITEM_VIEW_PARAMS = Object.keys(marketItemViewFiltersSchema.shape);

export function marketItemViewFilters(params: URLSearchParams) {
    const filters = marketItemViewFiltersSchema.parse(Object.fromEntries(params));
    // Spread over the loaded filters, an absent key would keep a corruption filter just cleared.
    return { ...filters, corruption: filters.corruption };
}

/** The identification a search filters by; categories that do not split by it match any. */
export function marketIdentification({
    category,
    identification,
}: Pick<MarketFilters, "category" | "identification">) {
    return marketSettings(category).identification ? identification : "all";
}

/**
 * One hour's asking prices across every listing currency, converted through chaos into the
 * display currency. Quantiles come from the per-currency summaries, so they are estimates when
 * more than one currency contributes. `unconverted` counts listings without an exchange rate.
 */
export const mergedMarketPriceSchema = z.object({
    count: z.number().int().positive(),
    unconverted: z.number().int().nonnegative(),
    mean: z.number().positive().nullable(),
    min: z.number().positive(),
    p10: z.number().positive(),
    p25: z.number().positive(),
    median: z.number().positive(),
    p75: z.number().positive(),
    p90: z.number().positive(),
    max: z.number().positive(),
});
export type MergedMarketPrice = z.infer<typeof mergedMarketPriceSchema>;

/** A stash market's prices over the latest 24 hours and the last 7 UTC days, and their changes. */
export const marketPriceTrendSchema = z.object({
    sixHourly: z
        .array(z.number().nullable())
        .length(12)
        .describe(
            "Last priced hour in each six-hour block over 72 hours, oldest first. Empty blocks are null.",
        ),
    hourly: z
        .array(z.number().nullable())
        .describe(
            "Price in each of the 24 hours to the season's latest hour, oldest first; null where it had no price",
        ),
    daily: z
        .array(z.number().nullable())
        .describe(
            "Price on each of the 7 UTC days to the season's latest hour at the day's newest priced hour, oldest first",
        ),
    change24h: z
        .number()
        .nullable()
        .describe("Change from the first to the last price of `hourly`, as a fraction"),
    change3d: z
        .number()
        .nullable()
        .describe("Fractional change from the first to last priced six-hour block"),
    change7d: z
        .number()
        .nullable()
        .describe("Change from the first to the last price of `daily`, as a fraction"),
});

export const poe2ExchangeCategorySchema = z.enum(
    Object.keys(POE2_EXCHANGE_CATEGORIES) as [Poe2ExchangeCategory, ...Poe2ExchangeCategory[]],
);
export const marketExchangeCategorySchema = z.enum([
    ...new Set<MarketExchangeCategory>([
        ...marketCategorySchema.options,
        ...poe2ExchangeCategorySchema.options,
    ]),
] as [MarketExchangeCategory, ...MarketExchangeCategory[]]);

export const marketExchangeUnitSchema = z
    .literal(MARKET_EXCHANGE_UNIT)
    .describe("The currency exchange prices are in: Divine Orbs in every realm");

export const marketExchangeRowSchema = z.object({
    sixHourly: marketPriceTrendSchema.shape.sixHourly,
    currencyTrends: z
        .record(z.string(), marketPriceTrendSchema)
        .describe(
            "The same prices and changes in the game's second price currency (chaos in PoE 1, exalted in PoE 2), converted at each observation's rate before bucketing. get_season_exchange_item's item also has the game's other price currencies",
        ),
    itemId: z.string(),
    name: z.string(),
    category: marketExchangeCategorySchema,
    price: z
        .number()
        .nullable()
        .describe(
            "Units of the exchange unit per unit from the latest completed hour's trades, or else from the newest of the last 7 UTC days that traded (`current` false); cheapest eligible core pair, or null without a representative quote. A pair needs at least 10% of the busiest core pair’s traded hours and item units",
        ),
    via: z
        .object({ itemId: z.string(), name: z.string() })
        .nullable()
        .describe(
            "The item the price was converted through; the exchange unit itself for a direct pair",
        ),
    hour: z
        .number()
        .nullable()
        .describe(
            "The newest hour the price reflects, or without a price the newest hour the item traded in those days",
        ),
    current: z.boolean().describe("The price comes from the latest completed hour"),
    volume: z
        .number()
        .nullable()
        .describe(
            "Value traded per hour, in the exchange unit, over the last 7 UTC days, at the row's price",
        ),
    history: z
        .array(z.number().nullable())
        .describe("Price on each of the last 7 UTC days, oldest first"),
    change: z
        .number()
        .nullable()
        .describe("Change from the first to the last priced day of `history`, as a fraction"),
    hourly: z
        .array(z.number().nullable())
        .describe(
            "Price in each of the 24 hours to the latest completed hour, oldest first; null where the item did not trade",
        ),
    change24h: z
        .number()
        .nullable()
        .describe("Change from the first to the last priced hour of `hourly`, as a fraction"),
    change3d: z
        .number()
        .nullable()
        .describe("Fractional change from the first to last priced six-hour block"),
    pair: z
        .object({ quoteId: z.string(), name: z.string(), rate: z.number() })
        .nullable()
        .describe(
            "The pair with the most units of this item traded in those days, with units of the other item per unit at its newest rate",
        ),
});

/** An exchange row of a market list, with the units of the item traded recently. */
export const marketExchangeListRowSchema = marketExchangeRowSchema.extend({
    recentVolume: z.object({
        hourly: z
            .array(z.number())
            .describe(
                "Units of the item traded in each of the 24 hours to the latest, oldest first",
            ),
        daily: z
            .array(z.number())
            .describe("Units of the item traded on each of the last 7 UTC days, oldest first"),
    }),
});

export const marketExchangeItemInputSchema = marketFiltersSchema
    .pick({ realm: true, league: true, days: true })
    .extend({ itemId: z.string().startsWith("Metadata/Items/").max(255) });
export type MarketExchangeItemInput = z.infer<typeof marketExchangeItemInputSchema>;

const EXCHANGE_ID_PREFIX = "Metadata/Items/";

/** The path of an exchange item's page in a game's market. */
function exchangeItemPath(game: 1 | 2, itemId: string) {
    const item = itemId.slice(EXCHANGE_ID_PREFIX.length).split("/").map(encodeURIComponent);
    return `/${game}/market/exchange/${item.join("/")}`;
}

/** An exchange item's page, keeping the list's filters for the way back. */
export function marketExchangeLink(filters: MarketFilters, itemId: string) {
    const [path, query] = marketLink(filters).split("?");
    const params = new URLSearchParams(query);
    params.set("category", path!.split("/").at(-1)!);
    return `${exchangeItemPath(1, itemId)}?${params}`;
}

/** The exchange item ID of an exchange page's path after `/<game>/market/exchange/`. */
export function marketExchangeItemId(path: string) {
    return `${EXCHANGE_ID_PREFIX}${path}`;
}

/** The PoE 2 market lists only the currency exchange; there is no PoE 2 stash data. */
export const POE2_MARKET_DEFAULT_CATEGORY = "currency" satisfies Poe2ExchangeCategory;

export const poe2MarketFiltersSchema = marketFiltersSchema
    .pick({ league: true, q: true, days: true })
    .extend({ category: poe2ExchangeCategorySchema.or(z.literal("all")).default("all") });
export type Poe2MarketFilters = z.infer<typeof poe2MarketFiltersSchema>;

function poe2MarketParams(filters: Poe2MarketFilters) {
    return new URLSearchParams({ league: filters.league, days: filters.days, q: filters.q });
}

export function poe2MarketLink(filters: Poe2MarketFilters) {
    const category = filters.category === "all" ? POE2_MARKET_DEFAULT_CATEGORY : filters.category;
    return `/2/market/${category}?${poe2MarketParams(filters)}`;
}

/**
 * The PoE 2 market page for a `/1/market` URL with realm `poe2`, keeping its season and period
 * and searching for its item.
 */
export function poe2MarketRedirect(filters: MarketFilters) {
    const category = poe2ExchangeCategorySchema.safeParse(filters.category);
    return poe2MarketLink({
        league: filters.league,
        days: filters.days,
        q: (filters.item ?? filters.q).slice(0, 100),
        category: category.success ? category.data : "all",
    });
}

/** The PoE 1 watch lists page, keeping the market's realm, season, period and value currency. */
export function watchListsLink(
    filters: Pick<MarketFilters, "realm" | "league" | "days" | "currency">,
) {
    const params = new URLSearchParams({
        realm: filters.realm,
        league: filters.league,
        days: filters.days,
        currency: filters.currency,
    });
    return `/1/market/lists?${params}`;
}

/** The PoE 2 watch lists page, keeping the market's season and period. */
export function poe2WatchListsLink(filters: Pick<Poe2MarketFilters, "league" | "days">) {
    return `/2/market/lists?${new URLSearchParams({ league: filters.league, days: filters.days })}`;
}

/** A PoE 2 exchange item's page, keeping the list's filters for the way back. */
export function poe2MarketExchangeLink(filters: Poe2MarketFilters, itemId: string) {
    const params = poe2MarketParams(filters);
    params.set("category", filters.category);
    return `${exchangeItemPath(2, itemId)}?${params}`;
}

/** Path parameters take precedence over the same-named search parameters. */
export function parsePoe2MarketFilters(request: Request, params: { category?: string } = {}) {
    const parsed = poe2MarketFiltersSchema.safeParse({
        ...Object.fromEntries(new URL(request.url).searchParams),
        ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)),
    });
    if (!parsed.success) throw new Response("Invalid market filters", { status: 400 });
    return parsed.data;
}

export function marketLink(
    filters: MarketFilters,
    item?: {
        itemKey: string;
        identified: boolean;
        corrupted: boolean;
        signatureKind: string;
        signatureValue: string;
        /** Null or omitted for the market merging every link count. */
        links?: number | null;
    },
) {
    const params = new URLSearchParams({
        realm: filters.realm,
        league: filters.league,
        days: filters.days,
        q: filters.q,
        currency: filters.currency,
        page: String(filters.page),
        order: filters.order,
        ...(filters.changeWindow !== "3d" ? { changeWindow: filters.changeWindow } : {}),
        identification: filters.identification,
        ...(filters.corruption ? { corruption: filters.corruption } : {}),
    });
    const settings = marketSettings(filters.category);
    for (const param of MARKET_RANGE_PARAMS) {
        const bound = filters[param];
        if (bound !== undefined) params.set(param, String(bound));
    }
    // Another category's axes would empty this one's list.
    for (const param of settings.axes)
        if (filters[param] !== MARKET_AXES[param].empty) params.set(param, filters[param]);
    if (item) {
        // The item path has no category segment, so the query keeps it for links back to the list.
        params.set("category", filters.category);
        params.set("identified", String(item.identified));
        params.set("corrupted", String(item.corrupted));
        params.set("kind", item.signatureKind);
        params.set("value", item.signatureValue);
        if (item.links != null) params.set("links", String(item.links));
        return `/1/market/items/${encodeURIComponent(item.itemKey)}?${params}`;
    }
    return `/1/market/${filters.category === "all" ? MARKET_DEFAULT_CATEGORY : filters.category}?${params}`;
}

/** Path parameters take precedence over the same-named search parameters. */
export function parseMarketFilters(
    request: Request,
    params: { item?: string; category?: string } = {},
) {
    const parsed = marketFiltersSchema.safeParse({
        ...Object.fromEntries(new URL(request.url).searchParams),
        ...Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined)),
    });
    if (!parsed.success) throw new Response("Invalid market filters", { status: 400 });
    return parsed.data;
}
