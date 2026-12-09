import { exchangeCurrencyId } from "@poe-tools/market";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { TDatabase } from "~/db/client";
import {
    findCraftingRecipeListings,
    type RecipeListing,
    type RecipeMarket,
    recipeMarketKey,
} from "~/db/queries/crafting-recipes.queries";
import { getMarketExchangeLeagues, getMarketExchangePrices } from "~/db/queries/market.queries";
import { loadForbiddenIdentifyMarket } from "~/services/forbidden-identify.server";

vi.mock("~/db/queries/market.queries", () => ({
    getMarketExchangeLeagues: vi.fn(),
    getMarketExchangePrices: vi.fn(),
}));
vi.mock("~/db/queries/crafting-recipes.queries", async (importOriginal) => ({
    ...(await importOriginal<typeof import("~/db/queries/crafting-recipes.queries")>()),
    findCraftingRecipeListings: vi.fn(),
}));

const db = {} as TDatabase;
const hour = Date.parse("2026-12-09T09:00:00Z") / 1000;
const divineId = exchangeCurrencyId("divine")!;

const unidentifiedFlame: RecipeMarket = {
    itemKey: "unid:2DItems/Jewels/PuzzlePieceJewel_CleansingFire",
    signature: {
        kind: "forbidden-jewel-level",
        value: "ilvl 86-",
        identified: false,
        corrupted: true,
    },
};
const uberFlesh: RecipeMarket = {
    itemKey: "unid:2DItems/Jewels/PuzzlePieceJewel_GreatTangle",
    signature: {
        kind: "forbidden-jewel-level",
        value: "ilvl 87+",
        identified: false,
        corrupted: true,
    },
};
const deadeyeFlame: RecipeMarket = {
    itemKey: "Forbidden Flame",
    signature: { kind: "forbidden-jewel", value: "Deadeye", identified: true, corrupted: true },
};

type Entry = [RecipeMarket, RecipeListing];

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
    vi.mocked(getMarketExchangeLeagues).mockResolvedValue(["Covens", "Standard"]);
    vi.mocked(getMarketExchangePrices).mockResolvedValue({
        latestHour: hour,
        unit: "chaos",
        prices: new Map([[divineId, { price: 250, latestPrice: 250, hour, units24h: 9 }]]),
    });
    mockListings(
        [
            [unidentifiedFlame, { unitPrice: 4600, listingCount: 87, hour }],
            [uberFlesh, { unitPrice: 7000, listingCount: 8, hour }],
            [deadeyeFlame, { unitPrice: 25_000, listingCount: 3, hour: hour - 3600 }],
        ],
        [
            [unidentifiedFlame, { unitPrice: 4800, listingCount: 87, hour }],
            [uberFlesh, { unitPrice: 7400, listingCount: 8, hour }],
        ],
    );
});

describe("Forbidden jewel identify market", () => {
    it("prices both unidentified bands and every notable from lowest corrupted asks", async () => {
        const result = await loadForbiddenIdentifyMarket(db, null);
        expect(result).toMatchObject({ league: "Covens", error: null });
        expect(getMarketExchangeLeagues).toHaveBeenCalledWith(db, "pc");
        const calls = vi.mocked(findCraftingRecipeListings).mock.calls;
        expect(calls.map((call) => call[5])).toEqual(["lowest", "lower-quartile"]);
        const [, league, currency, markets, at] = calls[0]!;
        expect([league, currency, at]).toEqual(["Covens", "chaos", undefined]);
        // Four unidentified markets and both jewels' 165 notables.
        expect(markets).toHaveLength(4 + 2 * 165);
        expect(markets).toContainEqual(unidentifiedFlame);
        expect(markets).toContainEqual(deadeyeFlame);
        expect(markets.every((market) => market.signature?.corrupted)).toBe(true);
        // Only unidentified jewels are bought, so only they need an input price.
        expect(calls[1]![3]).toHaveLength(4);
        expect(calls[1]![3].every((market) => !market.signature?.identified)).toBe(true);
        expect(result.snapshot).toEqual({
            league: "Covens",
            fetchedAt: "2026-12-09T09:00:00.000Z",
            divine: 250,
            jewels: {
                "Forbidden Flame": {
                    unidentified: { "ilvl 86-": { value: 4600, listingCount: 87, input: 4800 } },
                    // biome-ignore lint/style/useNamingConvention: Keyed by notable name.
                    identified: { Deadeye: { value: 25_000, listingCount: 3 } },
                },
                // Eight listings are too few for an input price.
                "Forbidden Flesh": {
                    unidentified: { "ilvl 87+": { value: 7000, listingCount: 8 } },
                    identified: {},
                },
            },
        });
    });

    it("does not query prices for an unsupported league", async () => {
        const result = await loadForbiddenIdentifyMarket(db, "not-a-league");
        expect(result).toMatchObject({ league: "", snapshot: null });
        expect(result.error).toContain("not available");
        expect(findCraftingRecipeListings).not.toHaveBeenCalled();
    });

    it("explains when no Forbidden jewel ask was captured", async () => {
        mockListings([]);
        const result = await loadForbiddenIdentifyMarket(db, "Standard");
        expect(result.snapshot).toMatchObject({ league: "Standard", fetchedAt: null });
        expect(result.error).toContain("No Forbidden jewel asks");
    });
});
