import { exchangeCurrencyId, marketObservationRange } from "@poe-tools/market";
import { and, desc, eq, gte, inArray, lte, or } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { tStashPoe1UniqueHourly as hourly } from "~/db/schema/stash.unique-hourly";
import { marketProtectedAsk, mergeMarketPrices } from "~/lib/market-price-merge";
import { traceQuery, traceSpan } from "~/services/tracing.server";
import { findCraftingExchangePrices } from "./crafting-exchange.queries";

type Currency = "chaos" | "divine" | "exalted";
const CURRENCIES: Currency[] = ["chaos", "divine", "exalted"];

/** A stash market's exact signature and item state, e.g. a corrupted Forbidden jewel's notable. */
export type RecipeSignature = {
    kind: string;
    value: string;
    identified: boolean;
    corrupted: boolean;
};

/**
 * A captured beast species, a Chronicle of Atzoatl market by its open tier 3 rooms, a crafting
 * base market by its `base` signature value (e.g. a Cluster Jewel's skill, passives and band), or
 * any other stash market by its `signature`. All but `signature` markets are identified and
 * uncorrupted.
 */
export type RecipeMarket = {
    itemKey: string;
    rooms?: string;
    base?: string;
    signature?: RecipeSignature;
};

export type RecipeListing = {
    unitPrice: number;
    listingCount: number;
    hour: number;
    exchange?: { currency: Currency; unitPrice: number; rate: number };
};

export function recipeMarketKey({ itemKey, rooms, base, signature }: RecipeMarket) {
    if (signature)
        return [
            itemKey,
            signature.kind,
            signature.value,
            signature.identified,
            signature.corrupted,
        ].join("|");
    const value = rooms ?? base;
    return value === undefined ? itemKey : `${itemKey}|${value}`;
}

/**
 * Which merchant-tab ask prices a market: the spike-protected lowest ask (`marketProtectedAsk`)
 * of every currency's asks together, the lowest in any currency, or the lower quartile (the bottom
 * of the interquartile range) of every currency's asks together.
 */
export type RecipeAsk = "protected" | "lowest" | "lower-quartile";

/**
 * Each market's asking price in `currency` from its latest priced merchant-tab hour within 24
 * completed hours of `at`, from its asks in `currency`, chaos, divine and exalted, converted at
 * that hour's exchange rate. The spike-protected and lower-quartile asks are those of the asks
 * merged after conversion (`mergeMarketPrices`); a spike-protected ask from one other currency
 * keeps its conversion as `exchange`. The lowest ask is the cheapest of those currencies' lowest
 * asks after conversion. Markets without one are left out.
 */
export async function findCraftingRecipeListings(
    db: TDatabase,
    league: string,
    currency: Currency,
    markets: RecipeMarket[],
    at?: number,
    ask: RecipeAsk = "protected",
) {
    const rows = await recipeListingRows(db, league, markets, at);
    return selectListings(db, league, currency, rows, markets, ask, new Map());
}

/** Jewel inputs and outputs use different asks from the same listings and hourly rates. */
export async function findJewelListings(
    db: TDatabase,
    league: string,
    markets: RecipeMarket[],
    inputs = markets,
) {
    const rows = await recipeListingRows(db, league, markets);
    const rates = new Map<number, ReturnType<typeof findCraftingExchangePrices>>();
    const [listings, quartiles] = await Promise.all([
        selectListings(db, league, "chaos", rows, markets, "lowest", rates),
        selectListings(db, league, "chaos", rows, inputs, "lower-quartile", rates),
    ]);
    return { listings, quartiles };
}

async function recipeListingRows(
    db: TDatabase,
    league: string,
    markets: RecipeMarket[],
    at?: number,
) {
    if (!markets.length) return [];
    const beasts = markets.filter(
        (market) =>
            market.rooms === undefined &&
            market.base === undefined &&
            market.signature === undefined,
    );
    const temples = markets.filter((market) => market.rooms !== undefined);
    const bases = Map.groupBy(
        markets.filter((market) => market.base !== undefined),
        (market) => market.itemKey,
    );
    const signatures = Map.groupBy(
        markets.flatMap(({ itemKey, signature }) => (signature ? [{ itemKey, ...signature }] : [])),
        ({ itemKey, kind, identified, corrupted }) =>
            JSON.stringify([itemKey, kind, identified, corrupted]),
    );
    const clean = or(
        beasts.length
            ? and(
                  inArray(
                      hourly.itemKey,
                      beasts.map((market) => market.itemKey),
                  ),
                  // Rare beasts carry a `beast` signature; spirit beasts are uniques.
                  inArray(hourly.signatureKind, ["beast", ""]),
              )
            : undefined,
        ...temples.map((market) =>
            and(
                eq(hourly.itemKey, market.itemKey),
                eq(hourly.signatureKind, "temple"),
                eq(hourly.signatureValue, market.rooms!),
            ),
        ),
        // Crafting base markets merge identification, stored as identified.
        ...[...bases].map(([itemKey, entries]) =>
            and(
                eq(hourly.itemKey, itemKey),
                eq(hourly.signatureKind, "base"),
                inArray(
                    hourly.signatureValue,
                    entries.map((market) => market.base!),
                ),
            ),
        ),
    );
    const range = marketObservationRange(at);
    const hourlyListings = db
        .select({
            itemKey: hourly.itemKey,
            identified: hourly.identified,
            corrupted: hourly.corrupted,
            signatureKind: hourly.signatureKind,
            signatureValue: hourly.signatureValue,
            hour: hourly.hour,
            listingCount: hourly.listingCount,
            prices: hourly.prices,
        })
        .from(hourly)
        .where(
            and(
                eq(hourly.realm, "pc"),
                eq(hourly.league, league),
                // Like the market's default and commodity prices, asks come from merchant tabs.
                eq(hourly.tab, "merchant"),
                or(
                    clean && and(eq(hourly.identified, true), eq(hourly.corrupted, false), clean),
                    ...[...signatures.values()].map((entries) => {
                        const { itemKey, kind, identified, corrupted } = entries[0]!;
                        return and(
                            eq(hourly.itemKey, itemKey),
                            eq(hourly.signatureKind, kind),
                            inArray(
                                hourly.signatureValue,
                                entries.map((market) => market.value),
                            ),
                            eq(hourly.identified, identified),
                            eq(hourly.corrupted, corrupted),
                        );
                    }),
                ),
                gte(hourly.hour, range.earliestHour),
                lte(hourly.hour, range.latestHour),
            ),
        )
        .orderBy(desc(hourly.hour));
    return traceQuery("crafting.recipe_hourly_listings", hourlyListings, {
        "recipe.markets": markets.length,
    });
}

function selectListings(
    db: TDatabase,
    league: string,
    currency: Currency,
    rows: Awaited<ReturnType<typeof recipeListingRows>>,
    markets: RecipeMarket[],
    ask: RecipeAsk,
    rates: Map<number, ReturnType<typeof findCraftingExchangePrices>>,
) {
    const requested = new Set(markets.map(recipeMarketKey));
    const result = new Map<string, RecipeListing>();
    async function rate(from: Currency, hour: number) {
        let exchange = rates.get(hour);
        if (!exchange) {
            exchange = traceSpan("crafting.recipe_exchange_rates", () =>
                findCraftingExchangePrices(
                    db,
                    {
                        game: "poe1",
                        realm: "pc",
                        league,
                        currency,
                        itemIds: CURRENCIES.map((entry) => exchangeCurrencyId(entry)!),
                        conversion: "reference-currency-v1",
                        at: hour,
                    },
                    { exactHour: true },
                ),
            );
            rates.set(hour, exchange);
        }
        return (await exchange).quotes[exchangeCurrencyId(from)!]?.amount;
    }
    const order = [currency, ...CURRENCIES.filter((entry) => entry !== currency)];
    async function quote(
        prices: (typeof rows)[number]["prices"],
        hour: number,
    ): Promise<Pick<RecipeListing, "unitPrice" | "exchange"> | undefined> {
        if (ask !== "lowest") {
            const amounts = new Map<Currency, number>();
            for (const from of order) {
                if (!prices?.[from]) continue;
                const amount = from === currency ? 1 : await rate(from, hour);
                if (amount) amounts.set(from, amount);
            }
            const merged = mergeMarketPrices(prices, (from) => amounts.get(from as Currency));
            if (ask === "lower-quartile")
                return merged && merged.p25 > 0 ? { unitPrice: merged.p25 } : undefined;
            if (!merged) return undefined;
            const unitPrice = marketProtectedAsk(merged);
            const [source] = amounts.size === 1 ? amounts : [];
            if (!source || source[0] === currency) return { unitPrice };
            const [from, amount] = source;
            return {
                unitPrice,
                exchange: { currency: from, unitPrice: unitPrice / amount, rate: amount },
            };
        }
        let best: Pick<RecipeListing, "unitPrice" | "exchange"> | undefined;
        for (const from of order) {
            const original = prices?.[from]?.min;
            if (!original || original <= 0) continue;
            const amount = from === currency ? 1 : await rate(from, hour);
            if (!amount) continue;
            const unitPrice = original * amount;
            if (best && best.unitPrice <= unitPrice) continue;
            best =
                from === currency
                    ? { unitPrice }
                    : {
                          unitPrice,
                          exchange: { currency: from, unitPrice: original, rate: amount },
                      };
        }
        return best;
    }
    return traceSpan("crafting.recipe_select_quotes", async (span) => {
        for (const row of rows) {
            const exact = recipeMarketKey({
                itemKey: row.itemKey,
                signature: {
                    kind: row.signatureKind,
                    value: row.signatureValue,
                    identified: row.identified,
                    corrupted: row.corrupted,
                },
            });
            const key = requested.has(exact)
                ? exact
                : recipeMarketKey({
                      itemKey: row.itemKey,
                      rooms: row.signatureKind === "temple" ? row.signatureValue : undefined,
                      base: row.signatureKind === "base" ? row.signatureValue : undefined,
                  });
            if (!requested.has(key) || result.has(key) || !(row.listingCount > 0)) continue;
            const price = await quote(row.prices, row.hour);
            if (price)
                result.set(key, { ...price, listingCount: row.listingCount, hour: row.hour });
        }
        span.setAttributes({ "recipe.quotes": result.size, "recipe.rate_hours": rates.size });
        return result;
    });
}
