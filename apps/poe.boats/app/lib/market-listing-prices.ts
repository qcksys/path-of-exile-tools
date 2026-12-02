import type { MarketPriceSummary } from "~/db/schema/stash.unique-hourly";
import { marketProtectedAsk, mergeMarketPrices } from "~/lib/market-price-merge";

export type MarketListingPrice = {
    currency: string;
    /** The currency's spike-protected lowest ask (`marketProtectedAsk`). */
    ask: number;
    count: number;
    /** The ask in chaos; undefined when the currency has no exchange rate. */
    chaos?: number;
    /** The ask restated in chaos or divine so currencies can be compared. */
    equivalent?: { amount: number; currency: "chaos" | "divine" };
    /** Costs more than MARKET_OUTLIER_FACTOR times the most listed currency, in chaos. */
    outlier: boolean;
};

export const MARKET_OUTLIER_FACTOR = 3;

/** A chaos value in divine once it is worth at least one divine, otherwise in chaos, with the other as its equivalent. */
export function marketChaosPrice(chaos: number, divine: number | undefined) {
    if (divine && chaos >= divine)
        return {
            amount: chaos / divine,
            currency: "divine" as const,
            equivalent: { amount: chaos, currency: "chaos" as const },
        };
    return {
        amount: chaos,
        currency: "chaos" as const,
        equivalent: divine ? { amount: chaos / divine, currency: "divine" as const } : undefined,
    };
}

function equivalent(
    currency: string,
    chaos: number | undefined,
    divine: number | undefined,
): MarketListingPrice["equivalent"] {
    if (chaos === undefined) return undefined;
    if (currency === "divine") return { amount: chaos, currency: "chaos" };
    if (divine && (currency === "chaos" || chaos >= divine))
        return { amount: chaos / divine, currency: "divine" };
    if (currency === "chaos") return undefined;
    return { amount: chaos, currency: "chaos" };
}

/** The currency with the most listings; on a count tie the dearest, so no tied currency is hidden. */
export function marketMostListedPrice<Price extends { count: number; chaos?: number }>(
    prices: Price[],
) {
    return prices.reduce<Price | undefined>(
        (best, entry) =>
            !best ||
            entry.count > best.count ||
            (entry.count === best.count &&
                (entry.chaos ?? Number.NEGATIVE_INFINITY) >
                    (best.chaos ?? Number.NEGATIVE_INFINITY))
                ? entry
                : best,
        undefined,
    );
}

function protectedAsk(
    prices: Record<string, MarketPriceSummary> | null,
    rate: (currency: string) => number | undefined,
) {
    const merged = mergeMarketPrices(prices, rate);
    return merged && marketProtectedAsk(merged);
}

/**
 * A market's spike-protected lowest ask in chaos, its listings in every currency with an exchange
 * rate merged at that rate; null when no currency has one.
 */
export function marketListingAsk(
    prices: Record<string, MarketPriceSummary> | null,
    chaosRates: Record<string, number>,
) {
    return protectedAsk(prices, (currency) => (currency === "chaos" ? 1 : chaosRates[currency]));
}

/**
 * What a market's price cell shows, its spike-protected lowest ask (`marketListingAsk`), in chaos
 * and in divine. Without a divine rate, its divine listings alone price it in divine. A value is
 * null when the market has no prices or the rates cannot convert it.
 */
export function marketLockedPrice(
    prices: Record<string, MarketPriceSummary> | null,
    chaosRates: Record<string, number>,
) {
    const chaos = marketListingAsk(prices, chaosRates);
    const divine = chaosRates.divine;
    return {
        priceChaos: chaos,
        priceDivine: divine
            ? chaos === null
                ? null
                : chaos / divine
            : protectedAsk(prices, (currency) => (currency === "divine" ? 1 : undefined)),
    };
}

/**
 * The ask a market's price cell shows, with its listing currencies (`marketListingPrices`). Listed
 * in several currencies, `merged` is set and `price` is the market's ask in chaos
 * (`marketListingAsk`); listed in one, or with no rate for any, `price` is the most listed
 * currency's own ask.
 */
export function marketShownAsk(
    prices: Record<string, MarketPriceSummary> | null,
    chaosRates: Record<string, number>,
) {
    const listed = marketListingPrices(prices, chaosRates);
    const primary = marketMostListedPrice(listed);
    if (!primary) return undefined;
    const chaos = listed.length > 1 ? marketListingAsk(prices, chaosRates) : null;
    if (chaos === null) return { price: primary, listed, merged: false };
    const price: MarketListingPrice = {
        currency: "chaos",
        ask: chaos,
        count: listed.reduce((total, entry) => total + entry.count, 0),
        chaos,
        equivalent: equivalent("chaos", chaos, chaosRates.divine),
        outlier: false,
    };
    return { price, listed, merged: true };
}

/**
 * A row's listing currencies with each one's spike-protected lowest ask, cheapest first by chaos
 * value and then most listed. Chaos is restated in divine, divine in chaos, and other currencies
 * in divine once they are worth at least one divine, otherwise in chaos. Currencies costing more
 * than MARKET_OUTLIER_FACTOR times the most listed currency are flagged as outliers.
 */
export function marketListingPrices(
    prices: Record<string, MarketPriceSummary> | null,
    chaosRates: Record<string, number>,
): MarketListingPrice[] {
    const divine = chaosRates.divine;
    const entries = Object.entries(prices ?? {}).map(([currency, summary]) => {
        const ask = protectedAsk({ [currency]: summary }, () => 1)!;
        const rate = currency === "chaos" ? 1 : chaosRates[currency];
        return {
            currency,
            ask,
            count: summary.count,
            chaos: rate === undefined ? undefined : ask * rate,
        };
    });
    const common = marketMostListedPrice(entries)?.chaos;
    return entries
        .map((entry) => ({
            ...entry,
            equivalent: equivalent(entry.currency, entry.chaos, divine),
            outlier:
                common !== undefined &&
                entry.chaos !== undefined &&
                entry.chaos > common * MARKET_OUTLIER_FACTOR,
        }))
        .sort(
            (a, b) =>
                (a.chaos ?? Number.POSITIVE_INFINITY) - (b.chaos ?? Number.POSITIVE_INFINITY) ||
                b.count - a.count,
        );
}
