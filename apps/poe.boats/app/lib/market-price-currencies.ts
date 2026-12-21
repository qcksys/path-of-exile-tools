/**
 * The currencies each game's prices are shown in. The first is the exchange unit, Divine Orb in
 * both games; the second is the one the adaptive display uses below one Divine Orb.
 */
export const MARKET_PRICE_CURRENCIES = {
    poe1: ["divine", "chaos"],
    poe2: ["divine", "exalted", "chaos", "annul"],
} as const satisfies Record<"poe1" | "poe2", readonly string[]>;

export type MarketPriceCurrency =
    (typeof MARKET_PRICE_CURRENCIES)[keyof typeof MARKET_PRICE_CURRENCIES][number];

export const MARKET_PRICE_CURRENCY_NAMES: Record<MarketPriceCurrency, string> = {
    chaos: "Chaos Orb",
    divine: "Divine Orb",
    exalted: "Exalted Orb",
    annul: "Orb of Annulment",
};

/** Units of each price currency per unit of the game's exchange unit; currencies without a rate are absent. */
export type MarketPriceRates = Record<string, number>;
