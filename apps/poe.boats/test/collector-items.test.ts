// biome-ignore-all lint/style/useNamingConvention: Expectations use the official trade API field names.
import { exchangeCurrencyId, marketObservationRange } from "@poe-tools/market";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { createDbConnection } from "~/db/client";
import * as collectorQueries from "~/db/queries/collector-items.queries";
import * as rateQueries from "~/db/queries/market-rates.queries";
import {
    collectorFilters,
    collectorMarkets,
    listCollectorItems,
    loadCollectorGallery,
} from "~/lib/collector-items.server";

const gallery = (input = {}) => listCollectorItems(collectorFilters.parse(input)).items;

afterEach(() => {
    vi.restoreAllMocks();
});

it("includes every item and distinct artwork from both wiki lists", () => {
    const items = gallery({ rarity: "all" });
    expect(new Set(items.map((item) => item.name)).size).toBe(136);
    const pictures = items.flatMap((item) => item.artworks.map((art) => art.icon));
    expect(new Set(pictures).size).toBe(156);
    expect(pictures).toHaveLength(156);
    const artworks = items.flatMap((item) => item.artworks);
    expect(new Set(artworks.map((art) => art.asset)).size).toBe(156);
    expect(artworks.filter((art) => art.historicalAsk)).toHaveLength(135);
    expect(items.flatMap((item) => item.artworks.flatMap((art) => art.labels))).toHaveLength(165);
    expect(gallery({ collection: "base" })).toHaveLength(14);
    expect(gallery({ collection: "demigod" })).toHaveLength(10);
    const alternates = gallery({ collection: "alternate", rarity: "all" });
    expect(alternates).toHaveLength(134);
    expect(alternates.every((item) => item.originalListings === null)).toBe(true);
});

it("shows uniques including Demigods by default and preserves legacy base links", () => {
    const uniques = gallery();
    expect(uniques).toHaveLength(122);
    expect(uniques.every((item) => item.rarity === "unique")).toBe(true);
    expect(uniques.some((item) => item.group === "demigod")).toBe(true);
    const bases = gallery({ rarity: "nonunique", collection: "alternate" });
    expect(bases).toHaveLength(14);
    expect(bases.every((item) => item.rarity === "nonunique")).toBe(true);
    expect(gallery({ collection: "base" })).toEqual(bases);
});

it("orders both ways by the cheapest matching artwork at the latest direct mirror rate", async () => {
    const { latestHour } = marketObservationRange();
    const mirror = exchangeCurrencyId("mirror")!;
    const exalted = exchangeCurrencyId("exalted")!;
    const divine = exchangeCurrencyId("divine")!;
    const exchangeHour = (hour: number, divines: number, currency = mirror) => ({
        realm: "pc",
        league: "Standard",
        marketId: `${divine}|${currency}`,
        hour,
        volumeTraded: { [currency]: 2, [divine]: divines },
        lowestRatio: {},
        highestRatio: {},
    });
    const rates = vi
        .spyOn(rateQueries, "marketRateSnapshots")
        .mockResolvedValue([
            exchangeHour(latestHour - 3600, 200),
            exchangeHour(latestHour, 400),
            exchangeHour(latestHour, 1, exalted),
        ]);
    const price = (min: number) => ({ count: 1, min, median: min, max: min });
    vi.spyOn(collectorQueries, "findCollectorHours").mockResolvedValue([
        {
            asset: "2DItems/Rings/Ring2b",
            hour: latestHour,
            prices: { divine: price(900) },
            likelySales: 0,
        },
        {
            asset: "2DItems/Rings/CoralRingAlt",
            hour: latestHour,
            prices: { mirror: price(0.5), divine: price(170) },
            likelySales: 0,
        },
        {
            asset: "2DItems/Rings/AmethystAlt",
            hour: latestHour,
            prices: { divine: price(80) },
            likelySales: 0,
        },
        {
            asset: "2DItems/Rings/RubyRingAlt",
            hour: latestHour,
            prices: { mirror: price(2), exalted: price(500) },
            likelySales: 0,
        },
    ]);
    const db = createDbConnection("mysql://test:test@localhost/test");
    const sorted = (sort: string) =>
        loadCollectorGallery(db, collectorFilters.parse({ q: "Ring", rarity: "nonunique", sort }));
    const asc = await sorted("price-asc");
    expect(asc.mirrorRate).toEqual({ divines: 200, hour: latestHour });
    expect(rates).toHaveBeenCalledWith(
        db,
        { realm: "pc", league: "Standard" },
        expect.arrayContaining(["mirror"]),
        [latestHour],
    );
    expect(asc.items.slice(0, 3).map(({ name, lowestAsk }) => [name, lowestAsk?.amount])).toEqual([
        ["Amethyst Ring", 80],
        ["Coral Ring", 100],
        ["Ruby Ring", 250],
    ]);
    const desc = await sorted("price-desc");
    expect(desc.items.slice(0, 3).map((item) => item.name)).toEqual([
        "Ruby Ring",
        "Coral Ring",
        "Amethyst Ring",
    ]);
    expect(desc.items.slice(3).every((item) => item.lowestAsk === null)).toBe(true);
    expect(desc.items.slice(3)).toEqual(asc.items.slice(3));

    rates.mockResolvedValue([]);
    const missing = await sorted("price-desc");
    expect(missing.mirrorRate).toBeNull();
    expect(missing.items.slice(0, 3).map((item) => item.lowestAsk)).toEqual([
        { currency: "divine", amount: 170 },
        { currency: "divine", amount: 80 },
        { currency: "mirror", amount: 2 },
    ]);
});

it("takes per-currency minimum asks from the latest priced hour and sums classified sales across hours", () => {
    const markets = collectorMarkets([
        { asset: "original", hour: 2, prices: { mirror: { min: 5 } }, likelySales: 0 },
        { asset: "alternate", hour: 1, prices: null, likelySales: 3 },
        { asset: "original", hour: 4, prices: null, likelySales: 2 },
        {
            asset: "original",
            hour: 3,
            prices: { divine: { min: 82 }, mirror: { min: 1.5 } },
            likelySales: 1,
        },
        { asset: "original", hour: 3, prices: { divine: { min: 80 } }, likelySales: 0 },
        { asset: "original", hour: 1, prices: { chaos: { min: 25 } }, likelySales: 1 },
        { asset: "listed", hour: 5, prices: { mirror: { min: 1 } }, likelySales: 0 },
    ]);
    expect(markets.get("original")).toEqual({
        ask: {
            hour: 3,
            prices: [
                { currency: "divine", amount: 80 },
                { currency: "mirror", amount: 1.5 },
            ],
        },
        likelySales30d: 4,
    });
    expect(markets.get("alternate")).toEqual({ ask: null, likelySales30d: 3 });
    expect(markets.get("listed")?.likelySales30d).toBe(0);
    expect(markets.has("unobserved")).toBe(false);
});

it("keeps every Beacon artwork together and filters by item, base and season", () => {
    const [beacon] = gallery({ q: " golden FLAME ", collection: "demigod" });
    expect(beacon.name).toBe("Demigod's Beacon");
    expect(beacon.artworks.map((art) => art.labels)).toEqual([
        ["Original"],
        ["Emberwake", "Bloodgrip", "Soulthirst"],
    ]);
    const [season] = gallery({ q: "Emberwake", collection: "demigod" });
    expect(season.artworks).toEqual([beacon.artworks[1]]);
    expect(season.originalListings).toBeNull();
    expect(gallery({ q: "Demigod's Presence", collection: "alternate" })).toEqual([]);
    expect(gallery({ q: "missing item" })).toEqual([]);
});

it("links each artwork type to Standard asking prices across origins", () => {
    const [bounty] = gallery({ q: "Demigod's Bounty" });
    const [base] = gallery({ q: "Two-Stone Ring", collection: "base" });
    for (const [href, alternate, item, rarity] of [
        [bounty.originalListings, "false", { name: "Demigod's Bounty" }, "unique"],
        [bounty.alternateListings, "true", { name: "Demigod's Bounty" }, "unique"],
        [base.alternateListings, "true", { type: "Two-Stone Ring" }, "nonunique"],
    ] as const) {
        const url = new URL(href!);
        expect(url.origin + url.pathname).toBe("https://www.pathofexile.com/trade/search/Standard");
        expect(JSON.parse(url.searchParams.get("q")!)).toEqual({
            query: {
                ...item,
                status: { option: "any" },
                filters: {
                    type_filters: { filters: { rarity: { option: rarity } } },
                    misc_filters: { filters: { alternate_art: { option: alternate } } },
                },
            },
            sort: { price: "asc" },
        });
    }
    expect(base.originalListings).toBeNull();
});
