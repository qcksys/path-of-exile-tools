import { describe, expect, it } from "vite-plus/test";
import { minimumRotaKills } from "~/components/boss-rota-tracker";
import { BOSS_ENCOUNTERS } from "~/data/boss-encounters";
import { bossDropRows, formatDropChances, parseDropChances } from "~/lib/boss-drop-chances";
import { formatItemPrices, parseItemPrices } from "~/lib/boss-item-prices";
import { bossProfitChances } from "~/lib/boss-profit-chances";
import { bossCheapTierAsk, calculateBossRota } from "~/lib/boss-rota";
import { analyzeRotaLog, medianDropCount, rotaLogSchema, startRotaLog } from "~/lib/boss-rota-log";
import { marketProtectedAsk, mergeMarketPrices } from "~/lib/market-price-merge";
import { type BossQuote, bossRotaInputSchema } from "~/schemas/boss-rota";

const shaper = BOSS_ENCOUNTERS.shaper;
const quotes = new Map<string, BossQuote>();
for (const [name] of shaper.entries)
    quotes.set(name, { source: "exchange", hour: 3600, unitChaos: 3 });
for (const [name] of [...shaper.guaranteedDrops, ...shaper.drops, ...shaper.extraDrops]) {
    quotes.set(name, {
        source: "stash",
        hour: 3600,
        unitChaos: name.startsWith("Fragment of") ? 20 : 4,
        listings: 12,
        likelySales24h: name === "Dying Sun" ? 0 : 5,
    });
}

describe("solo boss rota", () => {
    it("charges four fragments per Shaper instance and counts each modeled drop once", () => {
        const result = calculateBossRota("shaper", shaper, 10, quotes);
        expect(result.perKill).toMatchObject({ entryChaos: 12, lootChaos: 25, profitChaos: 13 });
        expect(result.total).toMatchObject({ entryChaos: 120, lootChaos: 250, profitChaos: 130 });
        expect(result.profitChances.map((row) => row.averageNetChaos)).toEqual([
            13, 65, 130, 650, 1300,
        ]);
        expect(result.askOnlyChaosPerKill).toBeCloseTo(0.08);
        expect(result.poolValues.find((row) => row.pool === "Guaranteed")).toMatchObject({
            pricedChaosPerKill: 20,
            shareOfPricedLoot: 0.8,
            fullyPriced: true,
        });
        expect(result.profitChances.map(({ runs, chance }) => [runs, chance])).toEqual([
            [1, 1],
            [5, 1],
            [10, 1],
            [50, 1],
            [100, 1],
        ]);
        expect(result.drops.find((row) => row.name === "Fragment of Shape")?.pool).toBe(
            "Guaranteed",
        );
        expect(result.drops.find((drop) => drop.name === "Dying Sun")).toMatchObject({
            quantityPerKill: 0.02,
            valueChaos: 0.08,
        });
    });

    it("rolls one outcome per pool and independent additional drops, with strict break-even", () => {
        const half = { quantityPerKill: 0.5, quote: { unitChaos: 10 } };
        const exclusive = [
            { ...half, pool: "Unique Pool" },
            { ...half, pool: "Unique Pool" },
        ] as const;
        expect(bossProfitChances(10, [...exclusive]).map((x) => x.chance)).toEqual([0, 0, 0, 0, 0]);
        const drops = [
            { ...half, pool: "Additional Drops" },
            { ...half, pool: "Awakened Gems" },
        ] as const;
        const odds = bossProfitChances(10, [...drops]);
        expect(odds[0]?.chance).toBe(0.25);
        // Five runs profit on at least six successes out of ten independent 50% rolls.
        expect(Math.abs(odds[1]!.chance! - 386 / 1024)).toBeLessThan(0.05);
        expect(bossProfitChances(10, [...drops])).toEqual(odds);
        expect(bossProfitChances(null, [...drops]).every((x) => x.chance === null)).toBe(true);
        expect(
            bossProfitChances(10, [{ ...half, pool: "Guaranteed", quote: null }]).every(
                (x) => x.chance === null,
            ),
        ).toBe(true);
    });

    it("keeps missing revenue separate from missing entry costs and preserves losses", () => {
        const partial = new Map(quotes);
        partial.delete("Dying Sun");
        partial.set("Fragment of the Hydra", { source: "exchange", hour: 3600, unitChaos: 100 });
        const result = calculateBossRota("shaper", shaper, 10, partial);
        expect(result.total.profitChaos).toBeNull();
        expect(result.total.lootChaos).toBeNull();
        expect(result.total.profitFromPricedDropsChaos).toBeCloseTo(-840.8);
        expect(result.profitChances[2]?.averageNetChaos).toBeNull();
        expect(result.profitChances[2]?.pricedAverageNetChaos).toBeCloseTo(-840.8);
        partial.delete("Fragment of the Phoenix");
        expect(calculateBossRota("shaper", shaper, 10, partial).total).toMatchObject({
            entryChaos: null,
            profitFromPricedDropsChaos: null,
        });
        expect(calculateBossRota("shaper", shaper, 1, new Map()).total.pricedLootChaos).toBeNull();
    });

    it("uses four Uber fragments and distributes Maven's gem pool chance by weight", () => {
        const result = calculateBossRota(
            "uber-maven",
            BOSS_ENCOUNTERS["uber-maven"],
            5,
            new Map([["Reality Fragment", { source: "exchange", hour: 3600, unitChaos: 7 }]]),
        );
        expect(result.total.entryChaos).toBe(140);
        const gems = result.drops.filter((row) => row.name.startsWith("Awakened"));
        expect(gems).toHaveLength(3);
        expect(gems.reduce((sum, row) => sum + row.quantityPerKill, 0)).toBeCloseTo(0.02);
    });

    it("applies the source's invitation quantity only to the extra drops", () => {
        const result = calculateBossRota(
            "searing-exarch",
            BOSS_ENCOUNTERS["searing-exarch"],
            1,
            new Map(),
        );
        expect(result.quantityBonus).toBe(70);
        expect(result.drops.find((drop) => drop.name === "Dawnbreaker")?.quantityPerKill).toBe(
            0.63,
        );
        expect(
            result.drops.find((drop) => drop.name === "Exceptional Eldritch Ember")
                ?.quantityPerKill,
        ).toBeCloseTo(0.255);
    });

    it.each([
        [0, 0.15],
        [82.5, 0.27375],
        [1000, 1],
    ])(
        "recalculates additional drop odds, returns and new logs at %s%% quantity",
        (quantity, expected) => {
            const result = calculateBossRota(
                "eater-of-worlds",
                BOSS_ENCOUNTERS["eater-of-worlds"],
                5,
                new Map([
                    ["Screaming Invitation", { source: "stash", hour: 3600, unitChaos: 1 }],
                    [
                        "Exceptional Eldritch Ichor",
                        { source: "exchange", hour: 3600, unitChaos: 10 },
                    ],
                ]),
                undefined,
                quantity,
            );
            expect(result.quantityBonus).toBe(quantity);
            expect(
                result.drops.find((row) => row.name === "Melding of the Flesh")?.quantityPerKill,
            ).toBe(0.02);
            expect(result.profitChances[0]?.chance).toBeCloseTo(expected);
            expect(result.total.profitFromPricedDropsChaos).toBeCloseTo(5 * (10 * expected - 1));
            expect(
                startRotaLog(result, 5).drops.find(
                    (row) => row.name === "Exceptional Eldritch Ichor",
                )?.chance,
            ).toBeCloseTo(expected);
        },
    );
});

describe("boss drop cheap-tier ask", () => {
    // Nebulis' merchant asks in Covens: cheap rolls in chaos, high rolls and price-fixers in divine.
    const nebulis = mergeMarketPrices(
        {
            chaos: {
                count: 808,
                min: 4,
                p10: 10,
                p25: 20,
                median: 50,
                p75: 88,
                p90: 100,
                max: 700,
            },
            divine: { count: 1901, min: 1, p10: 1, p25: 1, median: 2, p75: 9, p90: 25, max: 1000 },
        },
        (currency) => ({ chaos: 1, divine: 169.27 })[currency],
    )!;

    it("prices a high-variance unique at its lowest ask, not its median ask", () => {
        expect(marketProtectedAsk(nebulis)).toBe(nebulis.median);
        expect(nebulis.median).toBeGreaterThan(200);
        expect(bossCheapTierAsk(nebulis)).toBe(4);
    });

    it("leaves a market whose asks agree to its locked ask", () => {
        const apostate = { count: 71, min: 2031, p10: 2200, p25: 2298, median: 2574 };
        expect(bossCheapTierAsk(apostate)).toBeUndefined();
        expect(marketProtectedAsk(apostate)).toBe(2031);
    });

    it.each([
        ["a quarter of the asks", { count: 400, min: 1, p25: 50, median: 100 }],
        ["fewer than ten cheap listings", { count: 36, min: 1, p25: 2, median: 100 }],
    ])("keeps the locked ask when the cheap tier is under %s", (_, price) => {
        expect(bossCheapTierAsk(price)).toBeUndefined();
    });

    it("takes a cheap tier of ten listings", () => {
        expect(bossCheapTierAsk({ count: 40, min: 1, p25: 2, median: 100 })).toBe(1);
    });
});

describe("edited drop chances", () => {
    it("reads and writes boss:drop=percent edits as fractions", () => {
        const text =
            "shaper:Dying Sun=10; shaper:Shaper's Touch=47;uber-cortex:Mask of the Tribunal=25";
        const { chances, issues } = parseDropChances(text);
        expect(issues).toEqual([]);
        expect(chances).toEqual({
            shaper: { "Dying Sun": 0.1, "Shaper's Touch": 0.47 },
            "uber-cortex": { "Mask of the Tribunal": 0.25 },
        });
        expect(formatDropChances(chances)).toBe(
            "shaper:Dying Sun=10;shaper:Shaper's Touch=47;uber-cortex:Mask of the Tribunal=25",
        );
        expect(parseDropChances("")).toEqual({ chances: {}, issues: [] });
    });

    it.each([
        ["shaper:Dying Sun=101", "is not a boss:drop=percent chance"],
        ["shaper:Dying Sun=-1", "is not a boss:drop=percent chance"],
        ["shaper:Dying Sun", "is not a boss:drop=percent chance"],
        ["nobody:Dying Sun=5", "is not a drop of boss nobody"],
        ["shaper:Fragment of the Hydra=5", "is not a drop of boss shaper"],
        // The other Unique Pool drops still add up to 98%.
        ["shaper:Dying Sun=3", "Unique Pool chances add up to 101%"],
    ])("refuses %s", (text, message) => {
        expect(parseDropChances(text).issues.join(" ")).toContain(message);
        expect(bossRotaInputSchema.safeParse({ chances: text }).success).toBe(false);
    });

    it("keeps every drop name free of the separators edits use", () => {
        for (const id of Object.keys(BOSS_ENCOUNTERS) as (keyof typeof BOSS_ENCOUNTERS)[])
            for (const { label } of bossDropRows(id)) expect(label).not.toMatch(/[:;=]/);
    });

    it("replaces a drop's Ledger chance, including an additional drop's quantity bonus", () => {
        const exarch = BOSS_ENCOUNTERS["searing-exarch"];
        const ledger = calculateBossRota("searing-exarch", exarch, 1, new Map());
        const edited = calculateBossRota(
            "searing-exarch",
            exarch,
            1,
            new Map(),
            undefined,
            undefined,
            {
                "Dissolution of the Flesh": 0.01,
                "Exceptional Eldritch Ember": 0.2,
            },
        );
        const row = (rows: typeof ledger.drops, name: string) =>
            rows.find((drop) => drop.name === name)!;
        expect(row(ledger.drops, "Exceptional Eldritch Ember")).toMatchObject({
            quantityPerKill: 0.255,
            ledgerQuantityPerKill: 0.255,
        });
        expect(row(edited.drops, "Exceptional Eldritch Ember")).toMatchObject({
            quantityPerKill: 0.2,
            ledgerQuantityPerKill: 0.255,
        });
        expect(row(edited.drops, "Dissolution of the Flesh")).toMatchObject({
            quantityPerKill: 0.01,
            ledgerQuantityPerKill: 0.02,
        });
        expect(row(edited.drops, "Dawnstrider").quantityPerKill).toBe(0.35);
    });

    it("values Shaper's drops and profit odds at edited chances", () => {
        const ledger = calculateBossRota("shaper", shaper, 1, quotes);
        const edited = calculateBossRota("shaper", shaper, 1, quotes, undefined, undefined, {
            "Shaper's Exalted Orb": 0,
        });
        // Shaper's Exalted Orb is worth 4c at a 12% chance in the shared quotes.
        expect(edited.perKill.lootChaos).toBeCloseTo(ledger.perKill.lootChaos! - 0.48);
        expect(
            startRotaLog(edited, 0).drops.find((d) => d.name === "Shaper's Exalted Orb"),
        ).toMatchObject({ chance: 0 });
    });
});

describe("your item prices", () => {
    it("reads and writes Item=chaos prices for entry items and drops", () => {
        const { prices, issues } = parseItemPrices(
            "Synthesising Fragment=10; Unidentified Watcher's Eye (2-mod)=900;Dying Sun=0",
        );
        expect(issues).toEqual([]);
        expect(prices).toEqual({
            "Synthesising Fragment": 10,
            "Unidentified Watcher's Eye (2-mod)": 900,
            "Dying Sun": 0,
        });
        expect(formatItemPrices(prices)).toBe(
            "Dying Sun=0;Synthesising Fragment=10;Unidentified Watcher's Eye (2-mod)=900",
        );
    });

    it.each([
        ["Dying Sun=-1", "is not an item=chaos price"],
        ["Dying Sun=", "is not an item=chaos price"],
        ["Dying Sun", "is not an item=chaos price"],
        ["Mirror of Kalandra=1", "is not a boss entry item or drop"],
    ])("refuses %s", (text, message) => {
        expect(parseItemPrices(text).issues.join(" ")).toContain(message);
        expect(bossRotaInputSchema.safeParse({ prices: text }).success).toBe(false);
    });

    it("prices a drop without a comparable market from your price", () => {
        const elder = BOSS_ENCOUNTERS.elder;
        const eye = "Unidentified Watcher's Eye (2-mod)";
        const mine = new Map<string, BossQuote>([[eye, { source: "custom", unitChaos: 900 }]]);
        const market = new Map<string, BossQuote>([
            [eye, { source: "stash", unitChaos: 5, hour: 3600 }],
        ]);
        const row = (quoted: Map<string, BossQuote>) =>
            calculateBossRota("elder", elder, 1, quoted).drops.find((drop) => drop.name === eye)!;
        expect(row(mine)).toMatchObject({
            quote: { source: "custom", unitChaos: 900 },
            valueChaos: 360,
        });
        // Without your price, the 2-mod jewel stays unpriced even when a quote happens to exist.
        expect(row(market).quote).toBeNull();
    });
});

describe("manual rota log", () => {
    it("starts with no kills and leaves per-kill returns unknown until the first kill", () => {
        const log = startRotaLog(calculateBossRota("shaper", shaper, 1, quotes), 0);
        expect(rotaLogSchema.safeParse(log).success).toBe(true);
        expect(analyzeRotaLog({ log, secondsPerKill: 90 })).toMatchObject({
            pricedLootChaos: 0,
            netPerHour: null,
            pricedNetPerHour: null,
        });
        const dropped = { ...log, drops: log.drops.map((d) => ({ ...d, count: 1 })) };
        expect(rotaLogSchema.safeParse(dropped).success).toBe(false);
        expect(minimumRotaKills(dropped)).toBe(4);
        expect(rotaLogSchema.safeParse({ ...dropped, kills: 4 }).success).toBe(true);
    });

    it.each([
        [1, 0, 0],
        [10, 1, 10],
        [1, 0.49, 0],
        [5, 0.5, 2],
        [10, 0.32, 3],
        [10000, 0.5, 5000],
        [10000, 0.00001, 0],
        [10000, 0.99999, 10000],
    ])("uses the lower median for %i kills at chance %f", (kills, chance, median) => {
        expect(medianDropCount(kills, chance)).toBe(median);
    });
    it("values counted drops at starting prices and preserves incomplete valuations", () => {
        const starting = new Map(quotes);
        starting.delete("Dying Sun");
        const log = startRotaLog(calculateBossRota("shaper", shaper, 10, starting), 10);
        const fragment = log.drops.find((row) => row.name === "Fragment of Shape")!;
        fragment.count = 7;
        const analyze = () => analyzeRotaLog({ log, secondsPerKill: 90 });
        expect(analyze()).toMatchObject({
            entryChaos: 120,
            lootChaos: 140,
            netChaos: 20,
            netPerHour: 80,
        });
        expect(analyze().drops.find((row) => row.name === fragment.name)).toMatchObject({
            median: 5,
            difference: 2,
        });
        log.drops.find((row) => row.name === "Dying Sun")!.count = 1;
        expect(analyze()).toMatchObject({
            lootChaos: null,
            pricedLootChaos: 140,
            netChaos: null,
            pricedNetChaos: 20,
            netPerHour: null,
            pricedNetPerHour: 80,
        });
        log.entryPerKill = null;
        expect(analyze()).toMatchObject({
            entryChaos: null,
            pricedNetChaos: null,
            pricedNetPerHour: null,
        });
        log.drops.find((row) => row.name === "Fragment of Knowledge")!.count = 4;
        expect(rotaLogSchema.safeParse(log).success).toBe(false);
    });
});
