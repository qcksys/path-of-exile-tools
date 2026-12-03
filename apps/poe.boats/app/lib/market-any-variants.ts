import type { MarketPriceSummary } from "~/db/schema/stash.unique-hourly";
import { mergePriceSummaries } from "~/lib/market-price-merge";

type MarketKey = {
    itemKey: string;
    identified: boolean;
    corrupted: boolean;
    signatureKind: string;
    signatureValue: string;
};

/** A market merged on read from several of an item's variant markets, its `parts`. */
type MarketAnyVariant = MarketKey & { parts: readonly string[] };

const FLASK_COUNTS = [2, 3, 4, 5];
const FOULBORN_FLASKS =
    "Rightmost # Magic Utility Flasks constantly apply their Flask Effects to you";

/** Variants whose flask count barely moves the price, or whose per-count markets are thin. */
const MARKET_ANY_VARIANTS: readonly MarketAnyVariant[] = [
    {
        itemKey: "Mageblood",
        identified: true,
        corrupted: false,
        signatureKind: "unique-mod-split",
        signatureValue: "Any Flasks",
        parts: FLASK_COUNTS.map((count) => `${count} Flasks`),
    },
    {
        itemKey: "Foulborn Mageblood",
        identified: true,
        corrupted: true,
        signatureKind: "foulborn",
        signatureValue: `${FOULBORN_FLASKS} (Any Flasks)`,
        parts: FLASK_COUNTS.map((count) => `${FOULBORN_FLASKS} (${count} Flasks)`),
    },
];

function sameState(a: Omit<MarketKey, "signatureValue">, b: Omit<MarketKey, "signatureValue">) {
    return (
        a.itemKey === b.itemKey &&
        Boolean(a.identified) === b.identified &&
        Boolean(a.corrupted) === b.corrupted &&
        a.signatureKind === b.signatureKind
    );
}

export function marketAnyVariant(key: MarketKey) {
    return MARKET_ANY_VARIANTS.find(
        (variant) => sameState(key, variant) && key.signatureValue === variant.signatureValue,
    );
}

/** The signature values a market's history is read from: a merged market's parts, else its own. */
export function marketSignatureValues(key: MarketKey) {
    return marketAnyVariant(key)?.parts ?? [key.signatureValue];
}

type VariantRow = MarketKey & {
    links: number | null;
    latestHour: number;
    periodSales: number;
    listingCount: number;
    prices: Record<string, MarketPriceSummary> | null;
};

/**
 * Adds each merged market whose item has at least two of its parts, before the first part. Rows
 * with a link count are left out of the merge: their market's merged row already counts them.
 */
export function withAnyVariants<Row extends VariantRow>(rows: Row[]): Row[] {
    const merged = new Map<Row, Row>();
    for (const variant of MARKET_ANY_VARIANTS) {
        const parts = rows.filter(
            (row) =>
                row.links === null &&
                sameState(row, variant) &&
                variant.parts.includes(row.signatureValue),
        );
        if (parts.length < 2) continue;
        const latestHour = Math.max(...parts.map((row) => row.latestHour));
        const current = parts.filter((row) => row.latestHour === latestHour);
        merged.set(parts[0]!, {
            ...parts[0]!,
            signatureValue: variant.signatureValue,
            latestHour,
            periodSales: parts.reduce((sum, row) => sum + row.periodSales, 0),
            listingCount: current.reduce((sum, row) => sum + row.listingCount, 0),
            prices: mergePriceSummaries(current.map((row) => row.prices)),
        });
    }
    return rows.flatMap((row) => {
        const any = merged.get(row);
        return any ? [any, row] : [row];
    });
}
