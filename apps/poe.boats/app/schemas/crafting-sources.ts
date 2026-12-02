import {
    convertExchangeQuote,
    type ExchangeQuote,
    exchangeCurrencyId,
    exchangePriceReferenceSchema,
    exchangeQuoteSchema,
    quoteExchangeSnapshot,
} from "@poe-tools/market";
import { z } from "zod";
import { emptyResonator } from "~/lib/crafting-empty-resonator";

const scope = {
    game: z.literal("poe1"),
    realm: z.literal("pc"),
    league: z.string().min(1).max(100),
    currency: z.enum(["chaos", "divine", "exalted"]),
    id: z.string().min(1).max(500),
};
const assumption = z.literal("rare-beast-mountain-lynx-v1").optional();
const yellowBeasts = z.literal("listing-count-weighted-mean-v1").optional();
const conversion = z.literal("exchange-v1").optional();
export const vendorUpgradeOptionsSchema = z.strictObject({
    inputId: z.string().min(1).max(500),
    conversion: exchangePriceReferenceSchema.shape.conversion,
});
export const vendorUpgradePathSchema = z.strictObject({
    inputId: z.string().min(1).max(500),
    inputName: z.string().min(1).max(100),
    outputId: z.string().min(1).max(500),
    outputName: z.string().min(1).max(100),
    quantity: z.number().int().positive().max(729),
    steps: z
        .array(
            z.strictObject({
                recipeId: z.string().min(1).max(150),
                inputId: z.string().min(1).max(500),
                inputName: z.string().min(1).max(100),
                outputId: z.string().min(1).max(500),
                outputName: z.string().min(1).max(100),
                inputQuantity: z.number().int().positive().max(729),
                outputQuantity: z.literal(1),
                method: z.literal("purchase").optional(),
                instructions: z.string().min(1).max(500).optional(),
                sourceUrl: z.url().startsWith("https://").max(1000).optional(),
            }),
        )
        .min(1)
        .max(6),
});
export const vendorUpgradeReferenceSchema = z.strictObject({
    ...scope,
    source: z.literal("vendor-upgrade"),
    path: vendorUpgradePathSchema,
    conversion: vendorUpgradeOptionsSchema.shape.conversion,
    ingredient: exchangeQuoteSchema,
});
export const vendorUpgradeQuoteSchema = vendorUpgradeReferenceSchema.extend({
    amount: z.number().positive(),
});
/** A beast or temple price saved from poe.ninja; a refresh rebinds it to captured listings. */
const ninjaReference = z.strictObject({
    ...scope,
    source: z.literal("poe.ninja"),
    assumption,
    yellowBeasts,
});
const recipeReference = z.strictObject({
    ...scope,
    source: z.literal("stash-recipe"),
    yellowBeasts,
});
/** One captured market's latest asking price in the project currency. */
const recipeListing = {
    unitPrice: z.number().positive(),
    listingCount: z.number().int().positive(),
    hour: z.number().int().nonnegative().multipleOf(3600),
    /** The one listing currency whose ask was converted at the hour's exchange rate. */
    exchange: z
        .strictObject({
            currency: scope.currency,
            unitPrice: z.number().positive(),
            rate: z.number().positive(),
        })
        .optional(),
};
export const commoditySourceReferenceSchema = z
    .strictObject({
        ...scope,
        source: z.literal("stash-commodity"),
        baseType: z.string().min(1).max(100),
        variant: z.literal(emptyResonator.variant).optional(),
        conversion,
        exchange: z
            .strictObject({
                currency: scope.currency,
                amount: z.number().positive(),
                low: z.number().positive(),
                high: z.number().positive(),
                quote: exchangeQuoteSchema,
            })
            .optional(),
    })
    .refine((reference) => {
        const resonator = emptyResonator.ids.some((id) => id === reference.id);
        if (resonator || reference.baseType === emptyResonator.baseType)
            return (
                resonator &&
                reference.baseType === emptyResonator.baseType &&
                reference.variant === emptyResonator.variant
            );
        return reference.variant === undefined;
    }, "Empty resonator prices require the exact family and versioned emptiness provenance.");
export const craftingSourceReferenceSchema = z.discriminatedUnion("source", [
    ninjaReference,
    recipeReference,
    commoditySourceReferenceSchema,
    vendorUpgradeReferenceSchema,
]);
export const recipeSourceQuoteSchema = recipeReference.extend({
    amount: z.number().positive(),
    /** The newest hour of the components' observations. */
    hour: z.number().int().nonnegative().multipleOf(3600),
    components: z
        .array(
            z.strictObject({
                /** The market's item key (a species or Chronicle of Atzoatl), or `yellow-beast`. */
                itemKey: z.string().min(1).max(200),
                /** The temple's open tier 3 rooms, for a Chronicle of Atzoatl. */
                rooms: z.string().max(200).optional(),
                quantity: z.number().int().positive().max(4),
                ...recipeListing,
                pool: z
                    .strictObject({
                        estimator: z.literal("listing-count-weighted-mean-v1"),
                        species: z
                            .array(
                                z.strictObject({
                                    name: z.string().min(1).max(200),
                                    ...recipeListing,
                                }),
                            )
                            .min(1)
                            .max(300),
                    })
                    .optional(),
            }),
        )
        .min(1)
        .max(4),
});
export const commoditySourceQuoteSchema = commoditySourceReferenceSchema
    .safeExtend({
        amount: z.number().positive(),
        hour: z.number().int().nonnegative().multipleOf(3600),
        low: z.number().positive(),
        high: z.number().positive(),
        samples: z.number().int().positive(),
        listingCount: z.number().int().positive(),
        uniqueSellers: z.number().int().positive(),
    })
    .refine(
        (quote) =>
            quote.low <= quote.amount &&
            quote.amount <= quote.high &&
            quote.samples <= quote.listingCount &&
            quote.uniqueSellers <= quote.listingCount,
        "Commodity price range or sample counts are inconsistent.",
    )
    .refine((value) => {
        const exchange = value.exchange;
        if (!exchange) return true;
        const rate = exchange.quote;
        if (
            rate.estimator === "cross-rate-v1"
                ? !rate.legs ||
                  rate.marketId !== null ||
                  rate.itemVolume !== null ||
                  rate.quoteVolume !== null ||
                  rate.low !== null ||
                  rate.high !== null
                : rate.legs !== undefined
        )
            return false;
        if (
            value.conversion !== "exchange-v1" ||
            exchange.currency === value.currency ||
            exchange.low > exchange.amount ||
            exchange.amount > exchange.high ||
            rate.realm !== value.realm ||
            rate.league !== value.league ||
            rate.hour !== value.hour ||
            rate.window !== undefined ||
            (rate.windowStart !== undefined && rate.windowStart !== value.hour) ||
            rate.itemId !== exchangeCurrencyId(exchange.currency) ||
            rate.quoteId !== exchangeCurrencyId(value.currency)
        )
            return false;
        const direct = (quote: ExchangeQuote) =>
            quote.estimator === "traded-volume-ratio-v1" &&
            quote.hour === value.hour &&
            quote.realm === value.realm &&
            quote.league === value.league &&
            quote.window === undefined &&
            (quote.windowStart === undefined || quote.windowStart === value.hour) &&
            quote.marketId !== null
                ? quoteExchangeSnapshot(
                      {
                          realm: quote.realm,
                          league: quote.league,
                          hour: value.hour,
                          marketId: quote.marketId,
                          volumeTraded: {
                              [quote.itemId]: quote.itemVolume ?? 0,
                              [quote.quoteId]: quote.quoteVolume ?? 0,
                          },
                          lowestRatio: null,
                          highestRatio: null,
                      },
                      quote.itemId,
                      quote.quoteId,
                  )
                : null;
        let verified = direct(rate);
        if (rate.estimator === "cross-rate-v1" && rate.legs) {
            const first = direct(rate.legs[0]);
            const second = direct(rate.legs[1]);
            if (
                first &&
                second &&
                first.amount === rate.legs[0].amount &&
                second.amount === rate.legs[1].amount
            )
                verified = convertExchangeQuote(first, second);
        }
        if (
            !verified ||
            verified.itemId !== rate.itemId ||
            verified.quoteId !== rate.quoteId ||
            verified.amount !== rate.amount
        )
            return false;
        return [
            [value.amount, exchange.amount],
            [value.low, exchange.low],
            [value.high, exchange.high],
        ].every(
            ([converted, original]) =>
                Math.abs(converted! - original! * rate.amount) <= Math.max(1, converted!) * 1e-10,
        );
    }, "Commodity conversion must preserve the original asking range and a valid matching-hour exchange quote.");
export const craftingSourceQuoteSchema = z.discriminatedUnion("source", [
    recipeSourceQuoteSchema,
    commoditySourceQuoteSchema,
    vendorUpgradeQuoteSchema,
]);
export const craftingSourceOptionsSchema = z.strictObject({
    ids: z.array(z.string().min(1).max(500)).min(1).max(500),
    realm: z.enum(["pc", "xbox", "sony", "poe2"]),
    assumption,
    conversion,
    vendorUpgrade: vendorUpgradeOptionsSchema.optional(),
    at: z.number().int().nonnegative().optional(),
});
export const craftingSourceResultSchema = z.strictObject({
    quotes: z.record(z.string(), craftingSourceQuoteSchema),
    missing: z.record(z.string(), z.string()),
});
export type CraftingSourceReference = z.infer<typeof craftingSourceReferenceSchema>;
export type CraftingSourceQuote = z.infer<typeof craftingSourceQuoteSchema>;
export type CraftingSourceOptions = z.infer<typeof craftingSourceOptionsSchema>;
export type CraftingSourceResult = z.infer<typeof craftingSourceResultSchema>;
export type CommoditySourceQuote = z.infer<typeof commoditySourceQuoteSchema>;
export type CommoditySourceIdentity = Pick<CommoditySourceQuote, "id" | "baseType" | "variant">;
export type VendorUpgradePath = z.infer<typeof vendorUpgradePathSchema>;
export type VendorUpgradeQuote = z.infer<typeof vendorUpgradeQuoteSchema>;
export type RecipeSourceQuote = z.infer<typeof recipeSourceQuoteSchema>;
