import { z } from "zod";
import { BOSS_ENCOUNTERS, type BossId } from "~/data/boss-encounters";
import { parseDropChances } from "~/lib/boss-drop-chances";
import { parseItemPrices } from "~/lib/boss-item-prices";

export const PROFIT_RUNS = [1, 5, 10, 50, 100] as const;
export const DROP_POOLS = [
    "Unique Pool",
    "Guaranteed",
    "Additional Drops",
    "Awakened Gems",
] as const;
export type DropPool = (typeof DROP_POOLS)[number];
const orderSchema = z.enum([
    "name",
    "cost",
    "loot",
    "profit",
    "total",
    "coverage",
    "chance1",
    "chance5",
    "chance10",
    "chance50",
    "chance100",
]);
export type BossOrder = z.infer<typeof orderSchema>;
export const dropChancesSchema = z
    .string()
    .max(8000)
    .default("")
    .superRefine((text, context) => {
        for (const message of parseDropChances(text).issues)
            context.addIssue({ code: "custom", message });
    })
    .describe(
        "Edited drop chances, as `boss:Drop name=percent` entries separated by `;` (e.g. `uber-cortex:Nebulis=35;uber-cortex:Mask of the Tribunal=25`). Each percent is the drop's chance per kill from 0 to 100 and replaces its Perandus Ledger chance, including any invitation quantity bonus. A boss's Guaranteed, Unique Pool and Awakened Gems chances, edited or not, cannot add up to more than 100%",
    );
export const itemPricesSchema = z
    .string()
    .max(8000)
    .default("")
    .superRefine((text, context) => {
        for (const message of parseItemPrices(text).issues)
            context.addIssue({ code: "custom", message });
    })
    .describe(
        "Your own unit prices, as `Item name=chaos` entries separated by `;` (e.g. `Synthesising Fragment=10;Dying Sun=50`). Each names a boss entry item or drop and replaces its market quote for every boss that uses it, including drops without a market price. An entry's quote then has source `custom` and keeps the market price in `marketUnitChaos`",
    );
export const invitationQuantitySchema = z
    .union([z.literal("").transform(() => undefined), z.coerce.number().nonnegative()])
    .optional();
export const bossRotaInputSchema = z.object({
    league: z.string().max(100).default(""),
    boss: z.enum(["all", ...(Object.keys(BOSS_ENCOUNTERS) as BossId[])]).default("all"),
    runs: z.coerce.number().int().min(1).max(10000).default(1),
    q: z.string().trim().max(100).default(""),
    pricing: z.enum(["all", "complete", "partial", "unknown"]).default("all"),
    order: orderSchema.default("profit"),
    direction: z.enum(["asc", "desc"]).default("desc"),
    blackStarQuantity: invitationQuantitySchema.describe(
        "Additional drop quantity percent on the Polaric Invitation (default 50)",
    ),
    exarchQuantity: invitationQuantitySchema.describe(
        "Additional drop quantity percent on the Incandescent Invitation (default 70)",
    ),
    eaterQuantity: invitationQuantitySchema.describe(
        "Additional drop quantity percent on the Screaming Invitation (default 70)",
    ),
    hungerQuantity: invitationQuantitySchema.describe(
        "Additional drop quantity percent on the Writhing Invitation (default 50)",
    ),
    chances: dropChancesSchema,
    prices: itemPricesSchema,
});
export type BossRotaInput = z.infer<typeof bossRotaInputSchema>;

const quoteSchema = z.object({
    source: z
        .enum(["exchange", "stash", "custom"])
        .describe("`custom` is the caller's own price from `prices`"),
    foulbornState: z.enum(["identified", "unidentified"]).optional(),
    invitationState: z.enum(["uncorrupted", "corrupted"]).optional(),
    unitChaos: z.number().nonnegative(),
    marketUnitChaos: z
        .number()
        .positive()
        .optional()
        .describe("The market price a `custom` price replaced, when the item has one"),
    hour: z.number().int().optional().describe("When the market observed it; absent for `custom`"),
    listings: z.number().int().nonnegative().optional(),
    likelySales24h: z.number().int().nonnegative().optional(),
    units24h: z.number().nonnegative().optional(),
});
export type BossQuote = z.infer<typeof quoteSchema>;

const marketSchema = z.object({
    href: z.string(),
    artName: z.string(),
    itemId: z.string().optional(),
    iconAsset: z.string().nullable().optional(),
    exact: z.boolean(),
});
export type BossItemMarket = z.infer<typeof marketSchema>;
export type LocatedBossQuote = BossQuote & { market?: BossItemMarket };
const itemSchema = z.object({
    name: z.string(),
    quantityPerKill: z.number().nonnegative(),
    quote: quoteSchema.nullable(),
    valueChaos: z.number().nonnegative().nullable(),
    market: marketSchema.nullable(),
});
const totalsSchema = z.object({
    entryChaos: z.number().nullable(),
    lootChaos: z.number().nullable(),
    profitChaos: z.number().nullable(),
    pricedLootChaos: z.number().nullable(),
    profitFromPricedDropsChaos: z.number().nullable(),
});
export const bossRotaResultSchema = z.object({
    rates: z.object({ source: z.url(), capturedOn: z.iso.date() }),
    league: z.string(),
    leagues: z.array(z.string()),
    priorLeagues: z
        .array(z.string())
        .describe(
            "Earlier leagues for inheriting per-boss kill times, in preference order, with the permanent league as a fallback.",
        ),
    runs: z.number().int(),
    chaosPerDivine: z.number().positive().nullable(),
    encounters: z.array(
        z.object({
            id: z.string(),
            name: z.string(),
            icon: z.string().nullable(),
            quantityBonus: z.number(),
            entries: z.array(itemSchema),
            drops: z.array(
                itemSchema.extend({
                    pool: z.enum(DROP_POOLS),
                    ledgerQuantityPerKill: z
                        .number()
                        .nonnegative()
                        .describe(
                            "The Perandus Ledger chance per kill, with the invitation quantity bonus; quantityPerKill differs when `chances` edits it",
                        ),
                }),
            ),
            profitChances: z.array(
                z.object({
                    runs: z.number().int(),
                    chance: z.number().min(0).max(1).nullable(),
                    averageNetChaos: z.number().nullable(),
                    pricedAverageNetChaos: z.number().nullable(),
                }),
            ),
            poolValues: z.array(
                z.object({
                    pool: z.enum(DROP_POOLS),
                    pricedChaosPerKill: z.number().nullable(),
                    shareOfPricedLoot: z.number().nullable(),
                    fullyPriced: z.boolean(),
                }),
            ),
            askOnlyChaosPerKill: z.number().nonnegative(),
            perKill: totalsSchema,
            total: totalsSchema,
        }),
    ),
});
export type BossRotaResult = z.infer<typeof bossRotaResultSchema>;
