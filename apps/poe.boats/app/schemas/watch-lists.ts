import { z } from "zod";
import { marketFiltersSchema } from "~/schemas/market";

export const WATCH_LISTS_MAX = 50;
export const WATCH_LIST_ENTRIES_MAX = 100;
/** Entries one price read accepts: every entry of a game's lists, up to this many. */
export const WATCH_PRICE_ENTRIES_MAX = 200;
/** Stash markets one price read accepts; the market list's page size. */
export const WATCH_PRICE_STASH_MAX = 50;

export const watchListGameSchema = z.enum(["poe1", "poe2"]);
export type WatchListGame = z.infer<typeof watchListGameSchema>;

const exchangeItemId = z
    .string()
    .startsWith("Metadata/Items/")
    .max(255)
    .describe("A Currency Exchange item ID, as get_season_market's `exchange` rows give it");
const displayName = z.string().trim().min(1).max(200);
export const WATCH_ART_ASSET = /^(Art\/)?2DItems\/[\w /'-]+(\.(dds|png|webp))?$/;
const artAsset = z
    .string()
    .max(255)
    .regex(WATCH_ART_ASSET)
    .describe("A stash market's `iconAsset`");

/** What a list entry tracks, without its display names. */
export const watchEntryRefSchema = z.discriminatedUnion("kind", [
    z
        .strictObject({ kind: z.literal("exchange"), itemId: exchangeItemId })
        .describe("An exchange item's price in the exchange unit (chaos, or exalted in PoE 2)"),
    z
        .strictObject({ kind: z.literal("pair"), itemId: exchangeItemId, quoteId: exchangeItemId })
        .describe("One exchange pair's rate: units of `quoteId` per unit of `itemId`"),
    z
        .strictObject({
            kind: z.literal("stash"),
            itemKey: z.string().min(1).max(255),
            identified: z.boolean(),
            corrupted: z.boolean(),
            signatureKind: z.string().max(32),
            signatureValue: z.string().max(255),
        })
        .describe(
            "A PoE 1 stash market, keyed as get_season_market's rows key it (every link count merged)",
        ),
]);
export type WatchEntryRef = z.infer<typeof watchEntryRefSchema>;

export const watchEntrySchema = z.discriminatedUnion("kind", [
    watchEntryRefSchema.options[0].extend({ name: displayName }),
    watchEntryRefSchema.options[1].extend({ name: displayName, quoteName: displayName }),
    watchEntryRefSchema.options[2].extend({
        name: displayName,
        iconAsset: artAsset.nullable(),
    }),
]);
export type WatchEntry = z.infer<typeof watchEntrySchema>;

export const watchIconSchema = z
    .union([exchangeItemId, artAsset])
    .describe("An exchange item ID or a stash market's art asset");

export const watchListIdSchema = z.string().min(1).max(64);
export const watchListNameSchema = z.string().trim().min(1).max(60);

export const watchListSchema = z.strictObject({
    id: watchListIdSchema,
    game: watchListGameSchema,
    name: watchListNameSchema,
    icon: watchIconSchema.nullable().describe("The chosen icon; null shows the first entry's art"),
    favorite: z.boolean().describe("The game's built-in Favorites list, which cannot be deleted"),
    entries: z.array(watchEntrySchema).max(WATCH_LIST_ENTRIES_MAX),
});
export type WatchList = z.infer<typeof watchListSchema>;

export const watchListsSchema = z.strictObject({
    format: z.literal(1),
    lists: z.array(watchListSchema).max(WATCH_LISTS_MAX),
});
export type WatchLists = z.infer<typeof watchListsSchema>;

export const createWatchListSchema = z.strictObject({
    game: watchListGameSchema,
    name: watchListNameSchema,
    icon: watchIconSchema.nullable().default(null),
});
export type CreateWatchList = z.infer<typeof createWatchListSchema>;

export const updateWatchListSchema = z.strictObject({
    id: watchListIdSchema,
    name: watchListNameSchema.optional(),
    icon: watchIconSchema.nullable().optional(),
});
export type UpdateWatchList = z.infer<typeof updateWatchListSchema>;

export const addWatchEntrySchema = z.strictObject({
    listId: watchListIdSchema.describe(
        "The list to add to; `favorites-poe1` or `favorites-poe2` is the game's Favorites list, created on first use",
    ),
    entry: watchEntrySchema,
});
export type AddWatchEntry = z.infer<typeof addWatchEntrySchema>;

export const removeWatchEntrySchema = z.strictObject({
    listId: watchListIdSchema,
    entry: watchEntryRefSchema,
});
export type RemoveWatchEntry = z.infer<typeof removeWatchEntrySchema>;

export const watchListPricesInputSchema = marketFiltersSchema
    .pick({ realm: true, league: true, days: true, currency: true })
    .extend({
        entries: z
            .array(watchEntryRefSchema)
            .max(WATCH_PRICE_ENTRIES_MAX)
            .refine(
                (entries) =>
                    entries.filter((entry) => entry.kind === "stash").length <=
                    WATCH_PRICE_STASH_MAX,
                `At most ${WATCH_PRICE_STASH_MAX} stash markets per read.`,
            ),
    });
export type WatchListPricesInput = z.infer<typeof watchListPricesInputSchema>;

export const watchPairRateSchema = z.strictObject({
    itemId: z.string(),
    quoteId: z.string(),
    name: z.string(),
    quoteName: z.string(),
    rate: z
        .number()
        .nullable()
        .describe("Units of `quoteId` per unit of `itemId` in `hour`; null without trades"),
    hour: z.number().nullable().describe("The newest hour the pair traded in the last 7 days"),
    current: z.boolean().describe("The pair traded in the season's latest hour"),
    change24h: z
        .number()
        .nullable()
        .describe("Change from the first to the last traded hour of the last 24, as a fraction"),
    change7d: z
        .number()
        .nullable()
        .describe(
            "Change from the first to the last traded hour of the last 7 days, as a fraction",
        ),
    units24h: z.number().describe("Units of `itemId` traded in the pair over the last 24 hours"),
});
export type WatchPairRate = z.infer<typeof watchPairRateSchema>;
