import { type ExchangeSnapshot, exchangeCurrencyId, listingCurrencyId } from "@poe-tools/market";
import { expect, it } from "vite-plus/test";
import {
    type MarketExchangeDaily,
    marketExchangeHistory,
    marketExchangeIqr,
    marketExchangeRecentPrices,
    marketExchangeRecentVolume,
    marketExchangeRows,
} from "~/lib/market-exchange";
import { poe2OrbRates } from "~/lib/poe2-orb-rates";

const hour = 1_792_836_000;
const DAY = 86400;
const today = Math.floor(hour / DAY) * DAY;
const chaos = exchangeCurrencyId("chaos")!;
const divine = exchangeCurrencyId("divine")!;
const exalted = exchangeCurrencyId("exalted")!;
const annul = listingCurrencyId("annul", "poe2")!;
const wisdom = listingCurrencyId("wisdom", "poe1")!;
const unknown = "Metadata/Items/Unknown";
const taintedExalted = "Metadata/Items/Currency/CurrencyHellscapeAddModToRare";
const teardrop = "Metadata/Items/Currency/CurrencyHellscapeUpgradeModTier";

function snapshot(
    item: string,
    itemVolume: number,
    quote: string,
    quoteVolume: number,
    at = hour,
): ExchangeSnapshot {
    return {
        realm: "pc",
        league: "Season",
        marketId: `${item}|${quote}`,
        hour: at,
        volumeTraded: { [item]: itemVolume, [quote]: quoteVolume },
        lowestRatio: null,
        highestRatio: null,
    };
}

it("quotes all six PoE 2 orb pairs directly in both directions for the selected league and hour", () => {
    const annul = listingCurrencyId("annul", "poe2")!;
    const trades = [
        snapshot(divine, 1, chaos, 500),
        snapshot(chaos, 1, exalted, 2),
        snapshot(exalted, 1100, divine, 1),
        snapshot(annul, 2, chaos, 3),
        snapshot(annul, 1, exalted, 4),
        snapshot(divine, 1, annul, 300),
    ].map((s) => ({ ...s, realm: "poe2" as const }));
    const { rates } = poe2OrbRates("Season", hour, trades);
    expect(rates).toHaveLength(12);
    expect(rates).toContainEqual({ from: "divine", to: "exalted", rate: 1100 });
    expect(rates).toContainEqual({ from: "annul", to: "divine", rate: 1 / 300 });
    expect(rates).toContainEqual({ from: "chaos", to: "annul", rate: 2 / 3 });
    for (const { from, to, rate } of rates)
        expect(rates.find((r) => r.from === to && r.to === from)?.rate).toBeCloseTo(1 / rate, 10);
    expect(
        poe2OrbRates("Season", hour, [
            { ...trades[0]!, league: "Other" },
            { ...trades[1]!, hour: hour - 3600 },
            { ...trades[2]!, volumeTraded: { [exalted]: 0, [divine]: 1 } },
            { ...trades[3]!, volumeTraded: { [annul]: 10 } },
            snapshot(divine, 1, chaos, 500),
        ]).rates,
    ).toEqual([]);
});

function daily(
    item: string,
    itemVolume: number,
    quote: string,
    quoteVolume: number,
    day = today,
    latestHour = day + 3600,
    tradedHours = 1,
): MarketExchangeDaily {
    return {
        marketId: `${item}|${quote}`,
        day,
        firstVolume: itemVolume,
        secondVolume: quoteVolume,
        tradedHours,
        latestHour,
    };
}

const names: Record<string, string> = {
    [chaos]: "Chaos Orb",
    [divine]: "Divine Orb",
    [exalted]: "Exalted Orb",
    [wisdom]: "Scroll of Wisdom",
    [annul]: "Orb of Annulment",
    [taintedExalted]: "Tainted Exalted Orb",
    [teardrop]: "Tainted Divine Teardrop",
};
const describe = (id: string) =>
    names[id] ? { name: names[id], category: "currency" as const } : undefined;
const byName = (rows: ReturnType<typeof marketExchangeRows>) =>
    Object.fromEntries(rows.map((row) => [row.name, row]));

it("prices each exchange item from the latest hour's trades", () => {
    const rows = marketExchangeRows(
        [
            snapshot(divine, 10, chaos, 2000),
            snapshot(exalted, 10, chaos, 50),
            // An older direct pair is excluded from the price.
            snapshot(wisdom, 100, chaos, 2, hour - 3600),
            snapshot(wisdom, 20_000, divine, 1),
            snapshot(unknown, 1, chaos, 1),
        ],
        [],
        hour,
        describe,
    );
    expect(byName(rows)).toEqual({
        "Chaos Orb": expect.objectContaining({ price: 1, current: true, hour }),
        "Divine Orb": expect.objectContaining({
            price: 200,
            current: true,
            hour,
            via: { itemId: chaos, name: "Chaos Orb" },
        }),
        "Exalted Orb": expect.objectContaining({ price: 5 }),
        "Scroll of Wisdom": expect.objectContaining({
            price: expect.closeTo(0.01, 9),
            current: true,
            via: { itemId: divine, name: "Divine Orb" },
            // Volume and trend come only from daily totals.
            volume: 0,
            change: null,
        }),
    });
});

it("excludes non-core pairs even when both legs are in the latest hour", () => {
    const rows = marketExchangeRows(
        [snapshot(teardrop, 6, taintedExalted, 6), snapshot(taintedExalted, 1, chaos, 320)],
        [],
        hour,
        describe,
    );
    expect(rows.find((row) => row.itemId === teardrop)).toMatchObject({
        price: null,
        via: null,
        hour,
    });
    const missingBridge = marketExchangeRows(
        [
            snapshot(teardrop, 6, taintedExalted, 6),
            snapshot(taintedExalted, 1, chaos, 320, hour - 3600),
        ],
        [],
        hour,
        describe,
    );
    // It traded in the latest hour, but has no rate.
    expect(missingBridge.find((row) => row.itemId === teardrop)).toMatchObject({
        price: null,
        hour,
        current: false,
    });
});

it("ignores a cheaper non-core pair when calculating the headline price", () => {
    const rows = marketExchangeRows(
        [
            snapshot(wisdom, 100, chaos, 2),
            snapshot(wisdom, 500, exalted, 1),
            snapshot(exalted, 10, chaos, 50),
        ],
        [],
        hour,
        describe,
    );
    expect(rows.find((row) => row.itemId === wisdom)?.price).toBe(0.02);
});

it("returns only requested rows while pricing them through Divine Orbs", () => {
    const snapshots = [snapshot(teardrop, 2, divine, 4), snapshot(divine, 1, chaos, 30)];
    const days = [daily(teardrop, 2, divine, 3), daily(divine, 1, chaos, 25)];
    const listed = [teardrop, wisdom];
    const all = marketExchangeRows(snapshots, days, hour, describe, listed);
    const projected = marketExchangeRows(
        snapshots,
        days,
        hour,
        describe,
        listed,
        0,
        "chaos",
        "listed",
    );
    expect(projected).toEqual(all.filter((row) => listed.includes(row.itemId)));
    expect(projected.map((row) => [row.itemId, row.price, row.via?.itemId])).toEqual([
        [teardrop, 60, divine],
        [wisdom, null, undefined],
    ]);
});

it("falls back to the newest traded day's volume-weighted price when the latest hour has none", () => {
    const rows = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2000), snapshot(wisdom, 0, chaos, 0)],
        [
            daily(wisdom, 400, chaos, 4, today - 2 * DAY, today - 2 * DAY + 7200),
            daily(wisdom, 100, chaos, 2, today - DAY, today - DAY + 18000),
            daily(divine, 10, chaos, 2000),
        ],
        hour,
        describe,
        [wisdom],
    );
    expect(rows.find((row) => row.itemId === wisdom)).toMatchObject({
        price: 0.02,
        current: false,
        hour: today - DAY + 18000,
        via: { itemId: chaos, name: "Chaos Orb" },
    });
    // Conversion legs come from the same day, never one leg from each.
    const mixed = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2000)],
        [daily(wisdom, 100, divine, 1, today - DAY), daily(divine, 10, chaos, 2000)],
        hour,
        describe,
        [wisdom],
    );
    expect(mixed.find((row) => row.itemId === wisdom)).toMatchObject({
        price: null,
        hour: today - DAY + 3600,
    });
});

it("keeps one observation of a pair stored under both orders", () => {
    const rows = marketExchangeRows(
        [
            snapshot(divine, 10, chaos, 2000, hour - 3600),
            { ...snapshot(chaos, 1500, divine, 10), marketId: `${chaos}|${divine}` },
        ],
        [daily(divine, 10, chaos, 1500), daily(chaos, 1500, divine, 10)],
        hour,
        describe,
    );
    expect(rows.find((row) => row.name === "Divine Orb")).toMatchObject({
        price: 150,
        current: true,
        hour,
    });
    // Both stored orders describe the same trades, so the volume counts them once, averaged
    // over the 155 hours since the window's first day.
    expect(rows.find((row) => row.name === "Divine Orb")?.volume).toBeCloseTo((10 * 150) / 155, 9);
});

it("averages volume from the league's first exchange hour when it is inside the window", () => {
    const rows = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2000)],
        [daily(divine, 10, chaos, 2000)],
        hour,
        describe,
        [],
        hour - 9 * 3600,
    );
    expect(rows.find((row) => row.name === "Divine Orb")?.volume).toBeCloseTo((10 * 200) / 10, 9);
});

it("lists only listed items and items traded in the latest hour", () => {
    // A market first seen after the latest hour can share its daily total.
    const rows = marketExchangeRows([], [daily(wisdom, 100, chaos, 2)], hour, describe, [chaos]);
    expect(rows.map((row) => row.name)).toEqual(["Chaos Orb"]);
});

it("lists exchange items that did not trade without a price", () => {
    const rows = marketExchangeRows([snapshot(divine, 10, chaos, 2000)], [], hour, describe, [
        divine,
        chaos,
        wisdom,
        unknown,
    ]);
    expect(rows.find((row) => row.name === "Scroll of Wisdom")).toEqual({
        itemId: wisdom,
        name: "Scroll of Wisdom",
        category: "currency",
        price: null,
        via: null,
        hour: null,
        current: false,
        volume: null,
        history: [null, null, null, null, null, null, null],
        change: null,
        hourly: Array(24).fill(null),
        sixHourly: Array(12).fill(null),
        divineTrend: expect.objectContaining({ sixHourly: Array(12).fill(null), change3d: null }),
        change24h: null,
        change3d: null,
        pair: null,
    });
    expect(rows.map((row) => row.name).sort()).toEqual([
        "Chaos Orb",
        "Divine Orb",
        "Scroll of Wisdom",
    ]);
});

it("builds a 7-day trend, chaos value per hour and the most traded pair from daily totals", () => {
    const sixDaysAgo = today - 6 * DAY;
    const rows = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2100)],
        [
            daily(divine, 10, chaos, 1500, sixDaysAgo),
            daily(divine, 10, chaos, 2000),
            daily(divine, 2, exalted, 80),
            daily(exalted, 10, chaos, 50),
        ],
        hour,
        describe,
        [exalted],
    );
    const row = rows.find((entry) => entry.itemId === divine)!;
    expect(row.history).toEqual([150, null, null, null, null, null, 200]);
    expect(row.change).toBeCloseTo(1 / 3, 9);
    // 22 Divine Orbs over the 155 hours since the window's first day, at the latest hour's 210 chaos.
    expect(row.volume).toBeCloseTo((22 * 210) / 155, 9);
    expect(row.pair).toEqual({ quoteId: chaos, name: "Chaos Orb", rate: 210 });
    expect(rows.find((entry) => entry.itemId === exalted)?.pair).toEqual({
        quoteId: divine,
        name: "Divine Orb",
        rate: 2 / 80,
    });
});

it("prices each of the latest 24 hours, for 24-hour and 3-day changes beside the 7-day one", () => {
    const nulls = (length: number) => Array<null>(length).fill(null);
    const rows = marketExchangeRows(
        [
            snapshot(divine, 10, chaos, 1600, hour - 23 * 3600),
            // An earlier non-core pair cannot set the price.
            snapshot(exalted, 10, chaos, 50, hour - 3600),
            snapshot(wisdom, 500, exalted, 1, hour - 3600),
            // Before the 24 hours.
            snapshot(divine, 10, chaos, 1000, hour - 24 * 3600),
            snapshot(divine, 10, chaos, 2000),
        ],
        [
            daily(divine, 10, chaos, 1500, today - 2 * DAY),
            daily(divine, 10, chaos, 1800, today - DAY),
            daily(divine, 10, chaos, 2000),
        ],
        hour,
        describe,
        [wisdom],
    );
    const rowsById = Object.fromEntries(rows.map((row) => [row.itemId, row]));
    expect(rowsById[divine]).toMatchObject({
        hourly: [160, ...nulls(22), 200],
        change24h: 0.25,
        history: [null, null, null, null, 150, 180, 200],
    });
    expect(rowsById[divine]!.sixHourly).toEqual([...nulls(7), 100, 160, null, null, 200]);
    expect(rowsById[divine]!.change3d).toBe(1);
    expect(rowsById[divine]!.divineTrend.change3d).toBe(0);
    expect(rowsById[divine]!.change).toBeCloseTo(1 / 3, 9);
    expect(rowsById[wisdom]).toMatchObject({
        price: null,
        hourly: nulls(24),
        change24h: null,
    });
    // The exchange unit is worth 1 in every hour it traded.
    expect(rowsById[chaos]?.hourly).toEqual([1, ...nulls(21), 1, 1]);
    expect(rowsById[chaos]?.change24h).toBe(0);
    expect(rowsById[chaos]?.divineTrend.sixHourly).toEqual([
        ...nulls(7),
        1 / 100,
        1 / 160,
        null,
        null,
        1 / 200,
    ]);
    expect(rowsById[chaos]?.divineTrend.change3d).toBe(-0.5);
});

it("prices over 24 hours, weighted by units and recency, so a one-hour spike cannot set a price", () => {
    // Crimson Oil in Covens on 2026-11-30: about 1.5 chaos for 23 hours, then 407 units at 10.6.
    const spike = snapshot(teardrop, 407, chaos, 4318);
    const snapshots = [
        ...Array.from({ length: 23 }, (_, index) =>
            snapshot(teardrop, 900, chaos, 1350, hour - (index + 1) * 3600),
        ),
        spike,
    ];
    expect(marketExchangeRows([spike], [], hour, describe, [teardrop])[0]).toMatchObject({
        price: 4318 / 407,
        current: true,
    });
    // Hours 23 to 1 back count 1 to 23 times (276 in all); the latest hour counts 24 times.
    const price = marketExchangeRecentPrices(snapshots, [], hour, [teardrop]).get(teardrop)!;
    expect(price).toBeCloseTo((276 * 1350 + 24 * 4318) / (276 * 900 + 24 * 407), 9);
    expect(price).toBeLessThan(2);
});

it("counts the window's oldest hour once and the latest 24 times, leaving out earlier hours", () => {
    const prices = marketExchangeRecentPrices(
        [
            snapshot(wisdom, 100, chaos, 100, hour - 23 * 3600),
            snapshot(wisdom, 100, chaos, 200),
            // Before the 24 hours.
            snapshot(wisdom, 100, chaos, 10_000, hour - 24 * 3600),
        ],
        [],
        hour,
        [wisdom],
    );
    expect(prices.get(wisdom)).toBeCloseTo((100 + 24 * 200) / (100 + 24 * 100), 9);
});

it("prices a 24-hour rate through a bridge, counting a pair stored under both orders once", () => {
    const prices = marketExchangeRecentPrices(
        [
            snapshot(teardrop, 1, divine, 1000),
            snapshot(divine, 1, chaos, 300, hour - 3600),
            snapshot(divine, 1, chaos, 400),
            snapshot(chaos, 400, divine, 1),
            // Low volume for Tainted Divine Teardrop over the daily totals.
            snapshot(teardrop, 2, chaos, 130_000),
        ],
        [
            daily(teardrop, 24, divine, 24_000, today, today + 3600, 24),
            daily(divine, 24, chaos, 9_600, today, today + 3600, 24),
            daily(teardrop, 2, chaos, 130_000, today, today + 3600, 1),
        ],
        hour,
        [teardrop, divine, wisdom],
    );
    const divinePrice = (23 * 300 + 24 * 400) / (23 + 24);
    expect(prices.get(divine)).toBeCloseTo(divinePrice, 9);
    expect(prices.get(teardrop)).toBeCloseTo(1000 * divinePrice, 6);
    // Without trades in the 24 hours, an item has no rate.
    expect(prices.has(wisdom)).toBe(false);
});

it("returns an item's hourly chaos price and range through a bridge and each pair's hourly rates", () => {
    const ranged = (
        item: string,
        itemVolume: number,
        quote: string,
        quoteVolume: number,
        at: number,
        [low, high]: [number, number],
    ): ExchangeSnapshot => ({
        ...snapshot(item, itemVolume, quote, quoteVolume, at),
        lowestRatio: { [item]: 1, [quote]: low },
        highestRatio: { [item]: 1, [quote]: high },
    });
    const history = marketExchangeHistory(
        [
            ranged(teardrop, 6, divine, 12, hour - 3600, [1.8, 2.4]),
            snapshot(divine, 1, chaos, 300, hour - 3600),
            snapshot(teardrop, 4, divine, 8),
            ranged(teardrop, 1, chaos, 400, hour, [380, 410]),
            snapshot(divine, 2, chaos, 640),
        ],
        teardrop,
        describe,
    );
    expect(history.prices).toEqual([
        // Through Divine Orb, its pair's range scales by that orb's chaos price.
        {
            hour: hour - 3600,
            price: 600,
            divineRate: 300,
            low: 540,
            high: 720,
            p25: null,
            p75: null,
            via: divine,
            units: 6,
        },
        {
            hour,
            price: 400,
            divineRate: 320,
            low: 380,
            high: 410,
            p25: null,
            p75: null,
            via: chaos,
            units: 5,
        },
    ]);
    expect(history.pairs).toEqual([
        {
            quoteId: divine,
            name: "Divine Orb",
            divine: 2,
            hours: [
                { hour: hour - 3600, rate: 2, low: 1.8, high: 2.4, p25: null, p75: null, units: 6 },
                { hour, rate: 2, low: null, high: null, p25: null, p75: null, units: 4 },
            ],
            lowVolume: false,
        },
        {
            quoteId: chaos,
            name: "Chaos Orb",
            divine: 1.25,
            hours: [{ hour, rate: 400, low: 380, high: 410, p25: null, p75: null, units: 1 }],
            lowVolume: false,
        },
    ]);
});

it("marks pairs trading in under a tenth of the hours of the item's busiest pair as low volume", () => {
    const hours = (count: number) => Array.from({ length: count }, (_, i) => hour - i * 3600);
    const pairHours = (quote: string, count: number, units = 1) =>
        hours(count).map((at) => snapshot(teardrop, units, quote, 2, at));
    const lowVolume = (snapshots: ExchangeSnapshot[]) =>
        Object.fromEntries(
            marketExchangeHistory(snapshots, teardrop, describe).pairs.map((pair) => [
                pair.name,
                pair.lowVolume,
            ]),
        );
    expect(lowVolume([...pairHours(divine, 20), ...pairHours(chaos, 1)])).toEqual({
        "Divine Orb": false,
        "Chaos Orb": true,
    });
    // Exactly a tenth qualifies. A one-hour spike cannot disqualify the regular market.
    expect(lowVolume([...pairHours(divine, 20), ...pairHours(chaos, 2)])).toEqual({
        "Divine Orb": false,
        "Chaos Orb": false,
    });
    expect(lowVolume([...pairHours(divine, 20), ...pairHours(chaos, 1, 1_000)])).toEqual({
        "Divine Orb": false,
        "Chaos Orb": true,
    });
    expect(lowVolume(pairHours(chaos, 1))).toEqual({ "Chaos Orb": false });
});

it("leaves a low volume pair out of an item's hourly price, keeping its rates and units", () => {
    const at = hour - 3600;
    const history = marketExchangeHistory(
        [
            ...Array.from({ length: 20 }, (_, i) => hour - i * 3600).flatMap((traded) => [
                snapshot(teardrop, 1, divine, 1000, traded),
                snapshot(divine, 1, chaos, 400, traded),
            ]),
            snapshot(teardrop, 2, chaos, 130_000, at),
        ],
        teardrop,
        describe,
    );
    expect(history.prices.find((point) => point.hour === at)).toMatchObject({
        price: 400_000,
        via: divine,
        units: 3,
    });
    const thin = history.pairs.find((pair) => pair.quoteId === chaos)!;
    expect(thin.lowVolume).toBe(true);
    expect(thin.hours.map((point) => point.rate)).toEqual([65_000]);
});

it("leaves no price for an hour where only a low volume pair traded", () => {
    const at = hour - 3600;
    const history = marketExchangeHistory(
        [
            ...Array.from({ length: 20 }, (_, i) => hour - (i + 2) * 3600).flatMap((traded) => [
                snapshot(teardrop, 1, divine, 1000, traded),
                snapshot(divine, 1, chaos, 400, traded),
            ]),
            snapshot(teardrop, 2, chaos, 130_000, at),
        ],
        teardrop,
        describe,
    );
    expect(history.prices.find((point) => point.hour === at)).toMatchObject({
        price: null,
        via: null,
        units: 2,
    });
});

it("does not let a low volume pair set an item's latest price or daily trend", () => {
    const earlier = today - 3 * DAY;
    const days = [earlier, today - 2 * DAY, today - DAY, today];
    const rows = marketExchangeRows(
        [
            snapshot(teardrop, 1, divine, 1000),
            snapshot(divine, 1, chaos, 400),
            // Traded alongside the busy pair in the latest hour, and earlier in the window.
            snapshot(teardrop, 2, chaos, 130_000),
        ],
        [
            ...days.flatMap((day) => [
                daily(teardrop, 24, divine, 24_000, day, day + 3600, 24),
                daily(divine, 24, chaos, 9_600, day, day + 3600, 24),
            ]),
            daily(teardrop, 2, chaos, 130_000, earlier, earlier + 3600, 1),
        ],
        hour,
        describe,
    );
    const row = byName(rows)["Tainted Divine Teardrop"]!;
    expect(row).toMatchObject({ price: 400_000, via: { itemId: divine }, current: true });
    expect(row.history.filter((value) => value !== null)).toEqual([
        400_000, 400_000, 400_000, 400_000,
    ]);
    expect(row.change).toBe(0);
});

it("judges a low volume pair from the priced item's side, leaving its other side's price", () => {
    // Under a tenth of Divine Orb's hours on the Exalted Orb pair, but all of Exalted Orb's.
    const rows = marketExchangeRows(
        [snapshot(divine, 1, chaos, 400), snapshot(exalted, 1, divine, 1)],
        [
            daily(divine, 24, chaos, 9_600, today, today + 3600, 24),
            daily(exalted, 2, divine, 2, today, today + 3600, 1),
        ],
        hour,
        describe,
    );
    expect(byName(rows)).toMatchObject({
        "Divine Orb": { price: 400, via: { itemId: chaos } },
        "Exalted Orb": { price: 400, via: { itemId: divine } },
    });
});

it("estimates a symmetric IQR when the volume-weighted rate is the midpoint", () => {
    const { p25, p75 } = marketExchangeIqr(10, 20, 15, 9);
    expect(p25).toBeCloseTo(10 + Math.sqrt(0.25 * 10 * 5));
    expect(p75).toBeCloseTo(20 - Math.sqrt(0.25 * 10 * 5));
});

it("skews the estimated IQR towards the volume-weighted rate", () => {
    const middle = marketExchangeIqr(10, 20, 15, 100);
    const low = marketExchangeIqr(10, 20, 14, 100);
    const high = marketExchangeIqr(10, 20, 16, 100);
    expect(low.p25!).toBeLessThan(middle.p25!);
    expect(low.p75!).toBeLessThan(middle.p75!);
    expect(high.p25!).toBeGreaterThan(middle.p25!);
    expect(high.p75!).toBeGreaterThan(middle.p75!);
});

it("keeps the estimated IQR inside the range when the rate falls outside it", () => {
    const { p25, p75 } = marketExchangeIqr(10, 20, 30, 100);
    expect(p25!).toBeGreaterThanOrEqual(10);
    expect(p75!).toBeLessThanOrEqual(20);
});

it("needs more than 8 units and a range to estimate an IQR", () => {
    expect(marketExchangeIqr(10, 20, 15, 8)).toEqual({ p25: null, p75: null });
    expect(marketExchangeIqr(null, 20, 15, 100)).toEqual({ p25: null, p75: null });
    expect(marketExchangeIqr(10, 20, null, 100)).toEqual({ p25: null, p75: null });
    expect(marketExchangeIqr(10, 10, 10, 100)).toEqual({ p25: 10, p75: 10 });
});

it("estimates each hour's IQR in the exchange unit through a bridge", () => {
    const history = marketExchangeHistory(
        [
            {
                ...snapshot(teardrop, 100, divine, 150),
                lowestRatio: { [teardrop]: 1, [divine]: 1 },
                highestRatio: { [teardrop]: 1, [divine]: 2 },
            },
            snapshot(divine, 1, chaos, 300),
        ],
        teardrop,
        describe,
    );
    const direct = marketExchangeIqr(1, 2, 1.5, 100);
    expect(history.pairs[0]!.hours[0]).toMatchObject(direct);
    const [point] = history.prices;
    expect(point!.p25).toBeCloseTo(direct.p25! * 300);
    expect(point!.p75).toBeCloseTo(direct.p75! * 300);
});

it("prices PoE 2 items via the cheapest qualifying core currency", () => {
    const rows = marketExchangeRows(
        [
            snapshot(divine, 1, exalted, 400),
            snapshot(chaos, 10, exalted, 20),
            snapshot(wisdom, 100, chaos, 1),
            snapshot(teardrop, 1, chaos, 50),
            snapshot(teardrop, 10, divine, 3),
        ],
        [],
        hour,
        describe,
        [],
        0,
        "exalted",
    );
    expect(byName(rows)).toMatchObject({
        "Exalted Orb": { price: 1, current: true },
        "Divine Orb": { price: 400, via: { itemId: exalted } },
        "Chaos Orb": { price: 2, via: { itemId: exalted } },
        "Scroll of Wisdom": { price: 0.02, via: { itemId: chaos } },
        "Tainted Divine Teardrop": { price: 100, via: { itemId: chaos } },
    });
});

it("returns an item's hourly exalted price through a chaos bridge", () => {
    const history = marketExchangeHistory(
        [snapshot(chaos, 10, exalted, 20), snapshot(wisdom, 100, chaos, 1)],
        wisdom,
        describe,
        "exalted",
    );
    expect(history.prices).toEqual([
        {
            hour,
            price: 0.02,
            divineRate: null,
            currencyRates: { chaos: 2 },
            low: null,
            high: null,
            p25: null,
            p75: null,
            via: chaos,
            units: 100,
        },
    ]);
});

it("compares Divine costs and excludes a 13-unit Annulment market from the headline", () => {
    const snapshots = [
        snapshot(divine, 1000, exalted, 100000),
        snapshot(chaos, 10000, exalted, 40000),
        snapshot(annul, 1000, exalted, 50000),
        snapshot(teardrop, 10000, exalted, 1800000),
        snapshot(teardrop, 6000, chaos, 240000),
        snapshot(teardrop, 3500, divine, 6650),
        snapshot(teardrop, 13, annul, 26),
    ];
    const rows = marketExchangeRows(
        snapshots,
        [],
        hour,
        describe,
        [],
        0,
        "exalted",
        "listed-and-traded",
        teardrop,
    );
    const row = rows.find((r) => r.itemId === teardrop)!;
    expect(row).toMatchObject({ price: 160, via: { itemId: chaos } });
    expect(row.currencyTrends?.chaos?.hourly.at(-1)).toBe(40);
    expect(row.divineTrend.hourly.at(-1)).toBe(1.6);
    const history = marketExchangeHistory(snapshots, teardrop, describe, "exalted");
    expect(history.prices[0]).toMatchObject({ price: 160, divineRate: 100, via: chaos });
    expect(history.pairs.map((p) => [p.name, p.divine, p.lowVolume])).toEqual([
        ["Exalted Orb", 1.8, false],
        ["Chaos Orb", 1.6, false],
        ["Divine Orb", 1.9, false],
        ["Orb of Annulment", 1, true],
    ]);
});

it("uses the same core currency conversion in list values, charts and pair costs", () => {
    const snapshots = [
        snapshot(divine, 1000, exalted, 100000),
        snapshot(chaos, 10000, exalted, 50000),
        snapshot(chaos, 10000, divine, 400),
        snapshot(teardrop, 10000, exalted, 1800000),
        snapshot(teardrop, 6000, chaos, 240000),
    ];
    const rows = marketExchangeRows(snapshots, [], hour, describe, [], 0, "exalted");
    expect(byName(rows)["Chaos Orb"]).toMatchObject({ price: 4, via: { itemId: divine } });
    expect(byName(rows)["Tainted Divine Teardrop"]).toMatchObject({
        price: 160,
        via: { itemId: chaos },
    });
    const history = marketExchangeHistory(snapshots, teardrop, describe, "exalted");
    expect(history.prices[0]).toMatchObject({ price: 160, currencyRates: { chaos: 4 } });
    expect(history.pairs.find((p) => p.quoteId === chaos)?.divine).toBe(1.6);
});

it("sums each item's units traded across its markets by hour and UTC day", () => {
    const volumes = marketExchangeRecentVolume(
        [
            snapshot(wisdom, 500, chaos, 1),
            snapshot(wisdom, 200, divine, 1),
            snapshot(wisdom, 100, chaos, 1, hour - 3600),
            // Older than the 24 charted hours.
            snapshot(wisdom, 9_000, chaos, 1, hour - 24 * 3600),
        ],
        [
            daily(wisdom, 800, chaos, 2),
            daily(divine, 3, wisdom, 600),
            daily(wisdom, 50, chaos, 1, today - 6 * DAY),
            daily(wisdom, 9_000, chaos, 1, today - 7 * DAY),
        ],
        hour,
        [wisdom],
    );
    expect(volumes.get(wisdom)).toEqual({
        hourly: [...Array<number>(22).fill(0), 100, 700],
        daily: [50, 0, 0, 0, 0, 0, 1_400],
    });
    expect(volumes.has(chaos)).toBe(false);
});
