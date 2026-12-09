import { describe, expect, it } from "vite-plus/test";
import {
    calculateForbiddenIdentify,
    FORBIDDEN_IDENTIFY_NOTABLES,
    FORBIDDEN_NOTABLE_CHANCES,
    forbiddenIdentifyMarketLink,
    HIDDEN_NOTABLE_CHANCE,
} from "~/lib/forbidden-identify";
import { ASCENDANCY_CLASSES } from "~/lib/forbidden-jewels";
import type { ForbiddenIdentifySnapshot } from "~/schemas/arbitrage";

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const classChance = (level: keyof typeof FORBIDDEN_NOTABLE_CHANCES, className: string) =>
    sum(
        FORBIDDEN_NOTABLE_CHANCES[level]
            .filter((entry) => entry.className === className)
            .map((entry) => entry.chance),
    );

describe("Forbidden jewel notable odds", () => {
    it("makes every class equally likely, then every notable of that class", () => {
        const normal = FORBIDDEN_NOTABLE_CHANCES["ilvl 86-"];
        expect(normal).toHaveLength(158);
        expect(sum(normal.map((entry) => entry.chance))).toBeCloseTo(1);
        for (const className of Object.keys(ASCENDANCY_CLASSES))
            expect(classChance("ilvl 86-", className)).toBeCloseTo(1 / 7);
        const chance = (notable: string) => normal.find((entry) => entry.notable === notable);
        // The Scion's 18 options share a class's chance, as do the Shadow's 26 notables.
        expect(chance("Deadeye")).toMatchObject({ className: "Scion", chance: 1 / 7 / 18 });
        expect(chance("Pyromaniac")).toMatchObject({ className: "Shadow", chance: 1 / 7 / 26 });
        expect(normal.some((entry) => entry.hidden)).toBe(false);
    });

    it("leaves out Reliquarian, Luminary, the Ascendant's other choices and unrolled notables", () => {
        const notables = new Set(
            FORBIDDEN_NOTABLE_CHANCES["ilvl 87+"].map((entry) => entry.notable),
        );
        expect(
            FORBIDDEN_NOTABLE_CHANCES["ilvl 87+"].some((entry) =>
                ["Reliquarian", "Luminary"].includes(entry.ascendancy),
            ),
        ).toBe(false);
        expect(notables.has("Path of the Ranger")).toBe(false);
        expect(notables.has("Assassination Style")).toBe(false);
    });

    it("gives Uber jewels the hidden notables, one per class", () => {
        const uber = FORBIDDEN_NOTABLE_CHANCES["ilvl 87+"];
        expect(uber).toHaveLength(165);
        expect(sum(uber.map((entry) => entry.chance))).toBeCloseTo(1);
        const hidden = uber.filter((entry) => entry.hidden);
        expect(hidden.map((entry) => entry.className).sort()).toEqual(
            Object.keys(ASCENDANCY_CLASSES).sort(),
        );
        expect(sum(hidden.map((entry) => entry.chance))).toBeCloseTo(HIDDEN_NOTABLE_CHANCE);
        expect(uber.find((entry) => entry.notable === "Deadeye")?.chance).toBeCloseTo(
            (1 - HIDDEN_NOTABLE_CHANCE) / 7 / 18,
        );
        for (const className of Object.keys(ASCENDANCY_CLASSES))
            expect(classChance("ilvl 87+", className)).toBeCloseTo(1 / 7);
        expect(FORBIDDEN_IDENTIFY_NOTABLES).toHaveLength(165);
    });
});

/** Two priced Flame notables and both Flame markets; no Flesh asks. */
const snapshot: ForbiddenIdentifySnapshot = {
    league: "Covens",
    fetchedAt: "2026-12-09T09:00:00.000Z",
    divine: 250,
    jewels: {
        "Forbidden Flame": {
            unidentified: {
                "ilvl 86-": { value: 10, listingCount: 20, input: 12 },
                "ilvl 87+": { value: 20, listingCount: 5 },
            },
            identified: {
                // biome-ignore lint/style/useNamingConvention: Keyed by notable name.
                Deadeye: { value: 1800, listingCount: 4 },
                "Unleashed Potential": { value: 7000, listingCount: 1 },
                // Not a notable any jewel allocates, so never part of the value.
                "Path of the Ranger": { value: 99_999, listingCount: 1 },
            },
        },
        "Forbidden Flesh": { unidentified: {}, identified: {} },
    },
};

describe("Forbidden jewel identify value", () => {
    const { results } = calculateForbiddenIdentify(snapshot, { buffer: 0 });
    const find = (jewel: string, level: string) =>
        results.find((entry) => entry.jewel === jewel && entry.level === level)!;

    it("weights each notable's lowest ask by its chance, unpriced notables as nothing", () => {
        expect(results.map((entry) => `${entry.jewel} ${entry.level}`)).toEqual([
            "Forbidden Flame ilvl 86-",
            "Forbidden Flame ilvl 87+",
            "Forbidden Flesh ilvl 86-",
            "Forbidden Flesh ilvl 87+",
        ]);
        const normal = find("Forbidden Flame", "ilvl 86-");
        expect(normal.expectedValue).toBeCloseTo(1800 / 126);
        expect(normal).toMatchObject({
            outcomeCount: 158,
            pricedCount: 1,
            inputPrice: 12,
            inputAsk: "lower-quartile",
            inputListings: 20,
            cost: 12,
        });
        expect(normal.pricedChance).toBeCloseTo(1 / 126);
        expect(normal.profit).toBeCloseTo(1800 / 126 - 12);
        expect(normal.roi).toBeCloseTo(((1800 / 126 - 12) / 12) * 100);
        expect(normal.chanceAboveCost).toBeCloseTo(1 / 126);
        expect(normal.outcomes[0]).toMatchObject({ notable: "Deadeye", share: 1 });
    });

    it("adds the hidden notables to Uber jewels and buys at the lowest ask with few listings", () => {
        const uber = find("Forbidden Flame", "ilvl 87+");
        const deadeye = (1800 * (1 - HIDDEN_NOTABLE_CHANCE)) / 126;
        const unleashed = (7000 * HIDDEN_NOTABLE_CHANCE) / 7;
        expect(uber.expectedValue).toBeCloseTo(deadeye + unleashed);
        expect(uber).toMatchObject({ inputPrice: 20, inputAsk: "lowest", inputListings: 5 });
        expect(uber.outcomes.slice(0, 2)).toMatchObject([
            { notable: "Unleashed Potential", hidden: true, className: "Scion" },
            { notable: "Deadeye", hidden: false },
        ]);
        expect(uber.outcomes[0]!.share).toBeCloseTo(unleashed / (deadeye + unleashed));
    });

    it("leaves cost and profit out without an unidentified ask", () => {
        expect(find("Forbidden Flesh", "ilvl 86-")).toMatchObject({
            expectedValue: 0,
            pricedCount: 0,
            inputPrice: null,
            inputAsk: null,
            cost: null,
            profit: null,
            roi: null,
            chanceAboveCost: null,
        });
    });

    it("takes the buffer off sale values and adds it to costs", () => {
        const buffered = calculateForbiddenIdentify(snapshot, { buffer: 10 }).results[0]!;
        expect(buffered.expectedValue).toBeCloseTo((1800 / 126) * 0.9);
        expect(buffered.cost).toBeCloseTo(13.2);
        expect(() => calculateForbiddenIdentify(snapshot, { buffer: 100 })).toThrow();
    });

    it("links unidentified and identified markets to the Forbidden jewels market", () => {
        const link = (market: Parameters<typeof forbiddenIdentifyMarketLink>[2]) =>
            new URL(
                forbiddenIdentifyMarketLink("Covens", "Forbidden Flesh", market),
                "https://poe.boats",
            );
        const unidentified = link({ level: "ilvl 87+" });
        expect(unidentified.pathname).toBe(
            `/1/market/items/${encodeURIComponent("unid:2DItems/Jewels/PuzzlePieceJewel_GreatTangle")}`,
        );
        expect(Object.fromEntries(unidentified.searchParams)).toMatchObject({
            league: "Covens",
            category: "forbidden",
            corruption: "all",
            identified: "false",
            corrupted: "true",
            kind: "forbidden-jewel-level",
            value: "ilvl 87+",
        });
        const identified = link({ notable: "Hinekora, Death's Fury" });
        expect(identified.pathname).toBe("/1/market/items/Forbidden%20Flesh");
        expect(Object.fromEntries(identified.searchParams)).toMatchObject({
            identified: "true",
            corrupted: "true",
            kind: "forbidden-jewel",
            value: "Hinekora, Death's Fury",
        });
    });
});
