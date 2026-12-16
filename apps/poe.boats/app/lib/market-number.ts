const rateFormat = new Intl.NumberFormat("en", { maximumSignificantDigits: 4 });
const amountFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

export function formatRate(rate: number, directFormat = rateFormat) {
    if (rate > 0 && rate < 1) {
        const inverse = 1 / rate;
        // Four significant digits would turn prices like 0.9999 into 1/1.
        const denominator =
            inverse < 1.001 ? Number(inverse.toPrecision(7)) : rateFormat.format(inverse);
        return denominator === 1 ? "1" : `1/${denominator}`;
    }
    return directFormat.format(rate);
}

/** Large amounts shortened (1.2K, 3.4M); small ones as `marketNumber`. */
export function marketCompactNumber(value: number, currency?: string): string {
    if (Math.abs(value) < 1000) return marketNumber(value, currency);
    return new Intl.NumberFormat("en", {
        notation: "compact",
        maximumFractionDigits: 1,
    }).format(value);
}

/** Listing prices use fractions for small Divine amounts and at most two decimals otherwise. */
export function marketPriceNumber(value: number, currency?: string): string {
    if (currency === "divine") return formatRate(value, amountFormat);
    if (value > 0 && value < 0.01) return "< 0.01";
    return amountFormat.format(value);
}

export function marketNumber(value: number, currency?: string): string {
    if (currency === "divine" && value > 0 && value < 1) return formatRate(value);
    return Math.abs(value) < 1 ? rateFormat.format(value) : amountFormat.format(value);
}
