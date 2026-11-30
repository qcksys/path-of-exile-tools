import { exchangeCurrencyId } from "@poe-tools/market";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { TDatabase } from "~/db/client";
import {
    findCraftingRecipeListings,
    type RecipeListing,
    recipeMarketKey,
} from "~/db/queries/crafting-recipes.queries";
import { getMarketExchangeLeagues, getMarketExchangePrices } from "~/db/queries/market.queries";
import { loadClusterRecipeMarket } from "~/services/cluster-recipe.server";

vi.mock("~/db/queries/market.queries", () => ({
    getMarketExchangeLeagues: vi.fn(),
    getMarketExchangePrices: vi.fn(),
}));
vi.mock("~/db/queries/crafting-recipes.queries", async (importOriginal) => ({
    ...(await importOriginal<typeof import("~/db/queries/crafting-recipes.queries")>()),
    findCraftingRecipeListings: vi.fn(),
}));

const db = {} as TDatabase;
const hour = Date.parse("2026-11-17T03:00:00Z") / 1000;
const divineId = exchangeCurrencyId("divine")!;

function mockDivine(price: number | null) {
    vi.mocked(getMarketExchangePrices).mockResolvedValue({
        latestHour: hour,
        unit: "chaos",
        prices: new Map(
            price === null ? [] : [[divineId, { price, latestPrice: price, hour, units24h: 9 }]],
        ),
    });
}
const minion12 = {
    itemKey: "Large Cluster Jewel",
    base: "Minions deal 10% increased Damage · 12 passives · ilvl 84+",
};
const reservation3 = {
    itemKey: "Small Cluster Jewel",
    base: "6% increased Mana Reservation Efficiency of Skills · 3 passives · ilvl 84+",
};

type Entry = [{ itemKey: string; base: string }, RecipeListing];

/** Lowest asks, and lower-quartile asks for the read that asks for them. */
function mockListings(lowest: Entry[], quartile: Entry[] = []) {
    const listings = (entries: Entry[]) =>
        new Map(entries.map(([market, listing]) => [recipeMarketKey(market), listing]));
    vi.mocked(findCraftingRecipeListings).mockImplementation(async (...[, , , , , ask]) =>
        listings(ask === "lower-quartile" ? quartile : lowest),
    );
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getMarketExchangeLeagues).mockResolvedValue(["Current League", "Standard"]);
    mockDivine(155);
    mockListings(
        [
            [minion12, { unitPrice: 2945, listingCount: 41, hour }],
            [reservation3, { unitPrice: 1395, listingCount: 71, hour: hour - 3600 }],
        ],
        [[minion12, { unitPrice: 3100, listingCount: 41, hour }]],
    );
});

describe("cluster jewel recipe market", () => {
    it("prices every outcome from lowest chaos asks in the band of the requested item level", async () => {
        const result = await loadClusterRecipeMarket(db, null, 84);
        expect(result).toMatchObject({ league: "Current League", itemLevel: 84, error: null });
        expect(getMarketExchangeLeagues).toHaveBeenCalledWith(db, "pc");
        const calls = vi.mocked(findCraftingRecipeListings).mock.calls;
        expect(calls.map((call) => call[5])).toEqual(["lowest", "lower-quartile"]);
        const [, league, currency, markets, at] = calls[0]!;
        expect([league, currency, at]).toEqual(["Current League", "chaos", undefined]);
        expect(calls[1]![3]).toEqual(markets);
        expect(markets).toHaveLength(28 + 57 + 85);
        expect(markets).toContainEqual(minion12);
        expect(markets.every((market) => market.base?.endsWith(" · ilvl 84+"))).toBe(true);
        expect(getMarketExchangePrices).toHaveBeenCalledWith(db, {
            realm: "pc",
            league: "Current League",
            itemIds: [divineId],
        });
        expect(result.snapshot).toEqual({
            league: "Current League",
            band: { min: 84, max: 100 },
            fetchedAt: "2026-11-17T03:00:00.000Z",
            divine: 155,
            quotes: {
                "affliction_minion_damage:12": { value: 2945, listingCount: 41, input: 3100 },
                "affliction_reservation_efficiency_small:3": { value: 1395, listingCount: 71 },
            },
        });
    });

    it("gives an input price only to markets with more than 8 listings", async () => {
        const listing = (listingCount: number, unitPrice: number) => ({
            unitPrice,
            listingCount,
            hour,
        });
        mockListings(
            [
                [minion12, listing(9, 2900)],
                [reservation3, listing(8, 1300)],
            ],
            [
                [minion12, listing(9, 3000)],
                [reservation3, listing(8, 1350)],
            ],
        );
        const { snapshot } = await loadClusterRecipeMarket(db, null, 84);
        expect(snapshot?.quotes).toEqual({
            "affliction_minion_damage:12": { value: 2900, listingCount: 9, input: 3000 },
            "affliction_reservation_efficiency_small:3": { value: 1300, listingCount: 8 },
        });
    });

    it("leaves the divine rate out when the exchange has none", async () => {
        mockDivine(null);
        const result = await loadClusterRecipeMarket(db, null, 84);
        expect(result.snapshot).not.toHaveProperty("divine");
        expect(result.error).toBeNull();
    });

    it("reads the band that holds a lower item level", async () => {
        await loadClusterRecipeMarket(db, "Standard", 80);
        const [, league, , markets] = vi.mocked(findCraftingRecipeListings).mock.calls[0]!;
        expect(league).toBe("Standard");
        expect(markets.every((market) => market.base?.endsWith(" · ilvl 75–83"))).toBe(true);
    });

    it("does not query prices for an unsupported league", async () => {
        const result = await loadClusterRecipeMarket(db, "not-a-league", 84);
        expect(result).toMatchObject({ league: "", snapshot: null });
        expect(result.error).toContain("not available");
        expect(findCraftingRecipeListings).not.toHaveBeenCalled();
    });

    it("explains when no Cluster Jewel ask was captured", async () => {
        mockListings([]);
        const result = await loadClusterRecipeMarket(db, null, 84);
        expect(result.snapshot).toMatchObject({ fetchedAt: null, quotes: {} });
        expect(result.error).toContain("No Cluster Jewel asks");
    });
});
