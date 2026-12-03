import { describe, expect, it } from "vite-plus/test";
import type { MarketPriceSummary } from "~/db/schema/stash.unique-hourly";
import {
    marketAnyVariant,
    marketSignatureValues,
    withAnyVariants,
} from "~/lib/market-any-variants";

const hour = 1_792_836_000;
const FOULBORN_FLASKS =
    "Rightmost # Magic Utility Flasks constantly apply their Flask Effects to you";

function summary(count: number, price: number): MarketPriceSummary {
    return { count, min: price, median: price, max: price };
}

function variant(
    itemKey: string,
    signatureKind: string,
    signatureValue: string,
    {
        corrupted = false,
        identified = true,
        links = null as number | null,
        latestHour = hour,
        periodSales = 1,
        listingCount = 1,
        price = 100,
    } = {},
) {
    return {
        itemKey,
        identified,
        corrupted,
        signatureKind,
        signatureValue,
        links,
        latestHour,
        periodSales,
        listingCount,
        prices: { divine: summary(listingCount, price) },
    };
}

const mageblood = (value: string, options?: Parameters<typeof variant>[3]) =>
    variant("Mageblood", "unique-mod-split", value, options);
const foulborn = (value: string, options?: Parameters<typeof variant>[3]) =>
    variant("Foulborn Mageblood", "foulborn", value, options);

describe("Any Flasks Mageblood markets", () => {
    it("merges uncorrupted Mageblood flask counts before the best-selling one", () => {
        const rows = [
            mageblood("4 Flasks", { periodSales: 600, listingCount: 30, price: 265 }),
            mageblood("3 Flasks", { periodSales: 80, listingCount: 10, price: 263 }),
            mageblood("3 Flasks", { corrupted: true, periodSales: 30 }),
            mageblood("2 Flasks", { periodSales: 70, listingCount: 5, latestHour: hour - 3600 }),
        ];
        const result = withAnyVariants(rows);
        expect(result.map((row) => row.signatureValue)).toEqual([
            "Any Flasks",
            "4 Flasks",
            "3 Flasks",
            "3 Flasks",
            "2 Flasks",
        ]);
        expect(result[0]).toMatchObject({
            corrupted: false,
            periodSales: 750,
            latestHour: hour,
            // 2 Flasks had no listings in the latest hour.
            listingCount: 40,
            prices: { divine: { count: 40, min: 263, max: 265 } },
        });
    });

    it("merges corrupted Foulborn Mageblood flask counts", () => {
        const rows = [
            foulborn(`${FOULBORN_FLASKS} (4 Flasks)`, { periodSales: 830 }),
            foulborn(`${FOULBORN_FLASKS} (2 Flasks)`, { corrupted: true, periodSales: 14 }),
            foulborn(`${FOULBORN_FLASKS} (4 Flasks)`, { corrupted: true, periodSales: 9 }),
        ];
        const result = withAnyVariants(rows);
        expect(result.map((row) => [row.signatureValue, row.corrupted])).toEqual([
            [`${FOULBORN_FLASKS} (4 Flasks)`, false],
            [`${FOULBORN_FLASKS} (Any Flasks)`, true],
            [`${FOULBORN_FLASKS} (2 Flasks)`, true],
            [`${FOULBORN_FLASKS} (4 Flasks)`, true],
        ]);
        expect(result[1]).toMatchObject({ periodSales: 23, listingCount: 2 });
    });

    it("adds no merged market for corrupted Mageblood, uncorrupted Foulborn or a single part", () => {
        const rows = [
            mageblood("4 Flasks", { corrupted: true }),
            mageblood("3 Flasks", { corrupted: true }),
            mageblood("4 Flasks"),
            foulborn(`${FOULBORN_FLASKS} (4 Flasks)`),
            foulborn(`${FOULBORN_FLASKS} (3 Flasks)`),
        ];
        expect(withAnyVariants(rows)).toEqual(rows);
    });

    it("leaves link-count rows out of the merge", () => {
        const rows = [
            mageblood("4 Flasks", { listingCount: 3 }),
            mageblood("4 Flasks", { links: 0, listingCount: 3 }),
            mageblood("3 Flasks", { listingCount: 2 }),
        ];
        expect(withAnyVariants(rows)[0]).toMatchObject({
            signatureValue: "Any Flasks",
            listingCount: 5,
        });
    });

    it("reads a merged market's history from its parts", () => {
        const key = {
            itemKey: "Foulborn Mageblood",
            identified: true,
            corrupted: true,
            signatureKind: "foulborn",
            signatureValue: `${FOULBORN_FLASKS} (Any Flasks)`,
        };
        expect(marketAnyVariant(key)).toBeDefined();
        expect(marketSignatureValues(key)).toEqual(
            [2, 3, 4, 5].map((count) => `${FOULBORN_FLASKS} (${count} Flasks)`),
        );
        expect(marketSignatureValues({ ...key, corrupted: false })).toEqual([key.signatureValue]);
        expect(
            marketSignatureValues({ ...key, signatureValue: `${FOULBORN_FLASKS} (3 Flasks)` }),
        ).toEqual([`${FOULBORN_FLASKS} (3 Flasks)`]);
    });
});
