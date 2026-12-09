import { NORMAL_FORBIDDEN_LEVEL, UBER_FORBIDDEN_LEVEL } from "@poe-tools/market";
import { z } from "zod";

export const ArbitrageGameSchema = z.enum(["1", "2"]);
export type ArbitrageGame = z.infer<typeof ArbitrageGameSchema>;

export const RecipeCategorySchema = z.enum([
    "oils",
    "essences",
    "emotions",
    "runes",
    "currency",
    "cards",
]);
export type RecipeCategory = z.infer<typeof RecipeCategorySchema>;

const RecipeItemSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    quantity: z.number().int().positive(),
});

export const VendorRecipeSchema = z.object({
    id: z.string().min(1),
    game: ArbitrageGameSchema,
    category: RecipeCategorySchema,
    input: RecipeItemSchema,
    output: RecipeItemSchema,
    source: z.url(),
    method: z.enum(["purchase", "sell"]).optional(),
    notes: z.string().optional(),
});
export type VendorRecipe = z.infer<typeof VendorRecipeSchema>;

const minimumTradedUnits = z.number().int().nonnegative().default(0);

export const ArbitrageOptionsSchema = z.object({
    buffer: z.number().min(0).max(99),
    minimumProfit: z.number().nonnegative(),
    minimumInputUnits24h: minimumTradedUnits,
    minimumOutputUnits24h: minimumTradedUnits,
    category: z.union([z.literal("all"), RecipeCategorySchema]),
    sort: z.enum(["profit", "roi"]),
    showUnprofitable: z.boolean(),
});
export type ArbitrageOptions = z.input<typeof ArbitrageOptionsSchema>;

export const ManualVendorRecipeSchema = VendorRecipeSchema.pick({
    id: true,
    input: true,
    output: true,
    source: true,
}).extend({
    name: z.string().min(1),
    conditions: z.string().min(1),
    outcome: z.enum(["random", "item-dependent"]),
});
export type ManualVendorRecipe = z.infer<typeof ManualVendorRecipeSchema>;

export const RecipeScenarioSchema = ArbitrageOptionsSchema.pick({ buffer: true }).extend({
    inputCost: z.number().positive(),
    outputValue: z.number().nonnegative(),
});

export const DEFAULT_ARBITRAGE_OPTIONS: ArbitrageOptions = {
    buffer: 0,
    minimumProfit: 0,
    minimumInputUnits24h: 0,
    minimumOutputUnits24h: 0,
    category: "all",
    sort: "profit",
    showUnprofitable: false,
};

export const MarketQuoteSchema = z.object({
    /** Price over the last 24 completed hours, recent hours weighted more. */
    value: z.number().positive(),
    /** Price in the latest completed hour; absent when the item did not trade then. */
    latestValue: z.number().positive().optional(),
    units24h: z.number().int().nonnegative().optional(),
});
export type MarketQuote = z.infer<typeof MarketQuoteSchema>;

export const MarketSnapshotSchema = z.object({
    game: ArbitrageGameSchema,
    league: z.string().min(1),
    fetchedAt: z.iso.datetime(),
    quotes: z.record(z.string(), MarketQuoteSchema),
    /** Each recipe item's exchange page in the season market, by recipe item ID. */
    markets: z.record(z.string(), z.string()).optional(),
    unavailableCategories: z.array(RecipeCategorySchema),
});
export type MarketSnapshot = z.infer<typeof MarketSnapshotSchema>;

export const ClusterJewelSizeSchema = z.enum([
    "Small Cluster Jewel",
    "Medium Cluster Jewel",
    "Large Cluster Jewel",
]);
export type ClusterJewelSize = z.infer<typeof ClusterJewelSizeSchema>;

/** The lowest input item level, which the 5-for-1 recipe's output keeps; coerced from a query. */
export const ClusterRecipeItemLevelSchema = z.coerce.number().int().min(1).max(100);

const StashAskQuoteSchema = z.object({
    /** Lowest merchant-tab ask in chaos. */
    value: z.number().positive(),
    listingCount: z.number().int().positive(),
    /**
     * Lower quartile (bottom of the interquartile range) of the merchant-tab asks in chaos, the
     * price inputs can be bought in volume at; only with more than 8 listings.
     */
    input: z.number().positive().optional(),
});

export const ClusterRecipeSnapshotSchema = z.object({
    league: z.string().min(1),
    /** The market item level band holding the requested item level. */
    band: z.object({ min: z.number().int(), max: z.number().int() }),
    /** The newest hour any quote comes from, or null when none is priced. */
    fetchedAt: z.iso.datetime().nullable(),
    /** Chaos per Divine Orb on the PC exchange, to show asks in divines; absent without a rate. */
    divine: z.number().positive().optional(),
    /** Priced outcomes by `<skill id>:<passive count>`; missing outcomes are unpriced. */
    quotes: z.record(z.string(), StashAskQuoteSchema),
});
export type ClusterRecipeSnapshot = z.infer<typeof ClusterRecipeSnapshotSchema>;

export const ClusterRecipeOptionsSchema = ArbitrageOptionsSchema.pick({ buffer: true });
export type ClusterRecipeOptions = z.infer<typeof ClusterRecipeOptionsSchema>;

export const ClusterRecipeOutcomeResultSchema = z.object({
    id: z.string(),
    label: z.string(),
    passives: z.number().int(),
    /** Lowest chaos ask, or null when unpriced (counted as 0). */
    value: z.number().nullable(),
    listingCount: z.number().int(),
    /** Share of the size's expected value. */
    share: z.number(),
});

export const ClusterRecipeSizeResultSchema = z.object({
    baseType: ClusterJewelSizeSchema,
    outcomeCount: z.number().int(),
    pricedCount: z.number().int(),
    /** Average sale value per craft after the buffer, unpriced outcomes counting as 0. */
    expectedValue: z.number(),
    expectedValueWithoutTop: z.number(),
    medianValue: z.number(),
    /** Highest price per input that breaks even, inputs costing the buffer more. */
    breakEvenInput: z.number(),
    /** The lowest input price among outcome markets that have one, as the cheapest input on offer. */
    cheapestInput: z.number().nullable(),
    /** The outcome whose market offers the cheapest input, or null when none has an input price. */
    cheapestInputId: z.string().nullable(),
    cost: z.number().nullable(),
    profit: z.number().nullable(),
    roi: z.number().nullable(),
    /** Fraction of outcomes worth at least the cost after the buffer. */
    chanceAboveCost: z.number().nullable(),
    /** Break-even input price when outcomes asking under `below` go back into the recipe. */
    recycled: z.object({ below: z.number(), breakEvenInput: z.number() }),
    outcomes: z.array(ClusterRecipeOutcomeResultSchema),
});
export type ClusterRecipeSizeResult = z.infer<typeof ClusterRecipeSizeResultSchema>;

export const ForbiddenJewelNameSchema = z.enum(["Forbidden Flame", "Forbidden Flesh"]);
export type ForbiddenJewelName = z.infer<typeof ForbiddenJewelNameSchema>;

/** An unidentified Forbidden jewel's market: dropped by the normal or the Uber boss. */
export const ForbiddenJewelLevelSchema = z.enum([NORMAL_FORBIDDEN_LEVEL, UBER_FORBIDDEN_LEVEL]);
export type ForbiddenJewelLevel = z.infer<typeof ForbiddenJewelLevelSchema>;

const ForbiddenJewelQuotesSchema = z.object({
    /** Unidentified corrupted jewels by item level band. */
    unidentified: z.partialRecord(ForbiddenJewelLevelSchema, StashAskQuoteSchema),
    /** Identified corrupted jewels by allocated notable. */
    identified: z.record(z.string(), StashAskQuoteSchema.omit({ input: true })),
});

export const ForbiddenIdentifySnapshotSchema = z.object({
    league: z.string().min(1),
    /** The newest hour any quote comes from, or null when none is priced. */
    fetchedAt: z.iso.datetime().nullable(),
    /** Chaos per Divine Orb on the PC exchange, to show asks in divines; absent without a rate. */
    divine: z.number().positive().optional(),
    jewels: z.record(ForbiddenJewelNameSchema, ForbiddenJewelQuotesSchema),
});
export type ForbiddenIdentifySnapshot = z.infer<typeof ForbiddenIdentifySnapshotSchema>;

export const ForbiddenIdentifyOptionsSchema = ArbitrageOptionsSchema.pick({ buffer: true });
export type ForbiddenIdentifyOptions = z.infer<typeof ForbiddenIdentifyOptionsSchema>;

export const ForbiddenIdentifyOutcomeSchema = z.object({
    notable: z.string(),
    className: z.string(),
    ascendancy: z.string(),
    /** One of the notables only Uber bosses' jewels can roll. */
    hidden: z.boolean(),
    /** Chance an identified jewel allocates this notable. */
    chance: z.number(),
    /** Lowest chaos ask, or null when unpriced (counted as 0). */
    value: z.number().nullable(),
    listingCount: z.number().int(),
    /** Share of the expected value. */
    share: z.number(),
});

export const ForbiddenIdentifyResultSchema = z.object({
    jewel: ForbiddenJewelNameSchema,
    level: ForbiddenJewelLevelSchema,
    outcomeCount: z.number().int(),
    pricedCount: z.number().int(),
    /** Chance the notable rolled has an ask. */
    pricedChance: z.number(),
    /** Average sale value of the identified jewel after the buffer, unpriced notables as 0. */
    expectedValue: z.number(),
    /** The unidentified jewel's price, or null when it has no ask. */
    inputPrice: z.number().nullable(),
    /** Which ask `inputPrice` is: the lower quartile, or the lowest ask with too few listings. */
    inputAsk: z.enum(["lower-quartile", "lowest"]).nullable(),
    inputListings: z.number().int(),
    /** The input price after the buffer. */
    cost: z.number().nullable(),
    profit: z.number().nullable(),
    roi: z.number().nullable(),
    /** Chance the identified jewel is worth at least the cost after the buffer. */
    chanceAboveCost: z.number().nullable(),
    outcomes: z.array(ForbiddenIdentifyOutcomeSchema),
});
export type ForbiddenIdentifyResult = z.infer<typeof ForbiddenIdentifyResultSchema>;

export const MARKET_CURRENCIES = {
    "1": { id: "chaos", name: "Chaos Orb", short: "chaos" },
    "2": { id: "exalted", name: "Exalted Orb", short: "exalted" },
} as const;
