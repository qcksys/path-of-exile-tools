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
        "Divine Orb": expect.objectContaining({ price: 1, current: true, hour }),
        "Chaos Orb": expect.objectContaining({
            price: 1 / 200,
            current: true,
            hour,
            via: { itemId: divine, name: "Divine Orb" },
        }),
        "Exalted Orb": expect.objectContaining({ price: expect.closeTo(5 / 200, 12) }),
        "Scroll of Wisdom": expect.objectContaining({
            price: 1 / 20_000,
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
        [
            snapshot(teardrop, 6, taintedExalted, 6),
            snapshot(taintedExalted, 1, chaos, 320),
            snapshot(divine, 1, chaos, 200),
        ],
        [],
        hour,
        describe,
    );
    expect(rows.find((row) => row.itemId === taintedExalted)?.price).toBeCloseTo(1.6, 12);
    expect(rows.find((row) => row.itemId === teardrop)).toMatchObject({
        price: null,
        via: null,
        hour,
    });
    const missingBridge = marketExchangeRows(
        [
            snapshot(teardrop, 6, taintedExalted, 6),
            snapshot(taintedExalted, 1, chaos, 320, hour - 3600),
            snapshot(divine, 1, chaos, 200, hour - 3600),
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
            snapshot(divine, 1, chaos, 200),
        ],
        [],
        hour,
        describe,
    );
    // Through Exalted Orb it would be half this.
    expect(rows.find((row) => row.itemId === wisdom)?.price).toBeCloseTo(0.02 / 200, 12);
});

it("returns only requested rows while pricing them through Chaos Orbs", () => {
    const snapshots = [snapshot(teardrop, 2, chaos, 120), snapshot(divine, 1, chaos, 30)];
    const days = [daily(teardrop, 2, chaos, 90), daily(divine, 1, chaos, 25)];
    const listed = [teardrop, wisdom];
    const all = marketExchangeRows(snapshots, days, hour, describe, listed);
    const projected = marketExchangeRows(
        snapshots,
        days,
        hour,
        describe,
        listed,
        0,
        "poe1",
        "listed",
    );
    expect(projected).toEqual(all.filter((row) => listed.includes(row.itemId)));
    expect(projected.map((row) => [row.itemId, row.price, row.via?.itemId])).toEqual([
        [teardrop, 2, chaos],
        [wisdom, null, undefined],
    ]);
});

it("falls back to the newest traded day's volume-weighted price when the latest hour has none", () => {
    const rows = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2000), snapshot(wisdom, 0, chaos, 0)],
        [
            daily(wisdom, 400, chaos, 4, today - 2 * DAY, today - 2 * DAY + 7200),
            daily(wisdom, 100, chaos, 2, today - DAY, today - DAY + 18000),
            daily(divine, 10, chaos, 2000, today - 2 * DAY),
            daily(divine, 10, chaos, 2000, today - DAY),
            daily(divine, 10, chaos, 2000),
        ],
        hour,
        describe,
        [wisdom],
    );
    expect(rows.find((row) => row.itemId === wisdom)).toMatchObject({
        price: expect.closeTo(0.02 / 200, 12),
        current: false,
        hour: today - DAY + 18000,
        via: { itemId: chaos, name: "Chaos Orb" },
    });
    // Conversion legs come from the same day, never one leg from each.
    const mixed = marketExchangeRows(
        [snapshot(divine, 10, chaos, 2000)],
        [daily(wisdom, 100, chaos, 2, today - DAY), daily(divine, 10, chaos, 2000)],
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
    expect(rows.find((row) => row.name === "Chaos Orb")).toMatchObject({
        price: 1 / 150,
        current: true,
        hour,
    });
    // Both stored orders describe the same trades, so the volume counts them once, averaged
    // over the 155 hours since the window's first day.
    expect(rows.find((row) => row.name === "Chaos Orb")?.volume).toBeCloseTo(1500 / 150 / 155, 9);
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
    expect(rows.find((row) => row.name === "Chaos Orb")?.volume).toBeCloseTo(2000 / 200 / 10, 9);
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

it("builds a 7-day trend, divine value per hour and the most traded pair from daily totals", () => {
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
    const row = rows.find((entry) => entry.itemId === chaos)!;
    expect(row.history).toEqual([1 / 150, null, null, null, null, null, 1 / 200]);
    expect(row.change).toBeCloseTo(-0.25, 9);
    // 3,550 Chaos Orbs over the 155 hours since the window's first day, at the latest hour's
    // 210 chaos per divine.
    expect(row.volume).toBeCloseTo(3550 / 210 / 155, 9);
    expect(row.pair).toEqual({ quoteId: divine, name: "Divine Orb", rate: 1 / 210 });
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
        0,
        "poe1",
        "listed-and-traded",
        divine,
    );
    const rowsById = Object.fromEntries(rows.map((row) => [row.itemId, row]));
    expect(rowsById[chaos]).toMatchObject({
        hourly: [1 / 160, ...nulls(22), 1 / 200],
        change24h: expect.closeTo(-0.2, 12),
        history: [null, null, null, null, 1 / 150, 1 / 180, 1 / 200],
    });
    expect(rowsById[chaos]!.sixHourly).toEqual([
        ...nulls(7),
        1 / 100,
        1 / 160,
        null,
        null,
        1 / 200,
    ]);
    expect(rowsById[chaos]!.change3d).toBe(-0.5);
    expect(rowsById[chaos]!.currencyTrends).toBeUndefined();
    expect(rowsById[chaos]!.change).toBeCloseTo(-0.25, 9);
    expect(rowsById[wisdom]).toMatchObject({
        price: null,
        hourly: nulls(24),
        change24h: null,
    });
    // The exchange unit is worth 1 in every hour it traded.
    expect(rowsById[divine]?.hourly).toEqual([1, ...nulls(22), 1]);
    expect(rowsById[divine]?.change24h).toBe(0);
    // Only the item a detail page requests has its trend in the other price currencies.
    expect(rowsById[divine]?.currencyTrends?.chaos?.sixHourly).toEqual([
        ...nulls(7),
        100,
        160,
        null,
        null,
        200,
    ]);
    expect(rowsById[divine]?.currencyTrends?.chaos?.change3d).toBe(1);
});

it("prices over 24 hours, weighted by units and recency, so a one-hour spike cannot set a price", () => {
    // Crimson Oil in Covens on 2026-11-30: about 1.5 chaos for 23 hours, then 407 units at 10.6.
    const spike = [snapshot(teardrop, 407, chaos, 4318), snapshot(divine, 1, chaos, 200)];
    const snapshots = [
        ...Array.from({ length: 23 }, (_, index) => hour - (index + 1) * 3600).flatMap((at) => [
            snapshot(teardrop, 900, chaos, 1350, at),
            snapshot(divine, 1, chaos, 200, at),
        ]),
        ...spike,
    ];
    expect(marketExchangeRows(spike, [], hour, describe, [teardrop])[0]).toMatchObject({
        price: expect.closeTo(4318 / 407 / 200, 12),
        current: true,
    });
    // Hours 23 to 1 back count 1 to 23 times (276 in all); the latest hour counts 24 times.
    const price = marketExchangeRecentPrices(snapshots, [], hour, [teardrop]).get(teardrop)!;
    expect(price).toBeCloseTo((276 * 1350 + 24 * 4318) / (276 * 900 + 24 * 407) / 200, 12);
    expect(price).toBeLessThan(2 / 200);
});

it("counts the window's oldest hour once and the latest 24 times, leaving out earlier hours", () => {
    const prices = marketExchangeRecentPrices(
        [
            snapshot(wisdom, 100, chaos, 100, hour - 23 * 3600),
            snapshot(divine, 1, chaos, 200, hour - 23 * 3600),
            snapshot(wisdom, 100, chaos, 200),
            snapshot(divine, 1, chaos, 200),
            // Before the 24 hours.
            snapshot(wisdom, 100, chaos, 10_000, hour - 24 * 3600),
        ],
        [],
        hour,
        [wisdom],
    );
    expect(prices.get(wisdom)).toBeCloseTo((100 + 24 * 200) / (100 + 24 * 100) / 200, 12);
});

it("prices a 24-hour rate through a bridge, counting a pair stored under both orders once", () => {
    const prices = marketExchangeRecentPrices(
        [
            snapshot(teardrop, 1, chaos, 1000),
            snapshot(divine, 1, chaos, 300, hour - 3600),
            snapshot(divine, 1, chaos, 400),
            snapshot(chaos, 400, divine, 1),
            // Low volume for Tainted Divine Teardrop over the daily totals.
            snapshot(teardrop, 2, divine, 1),
        ],
        [
            daily(teardrop, 24, chaos, 24_000, today, today + 3600, 24),
            daily(divine, 24, chaos, 9_600, today, today + 3600, 24),
            daily(teardrop, 2, divine, 1, today, today + 3600, 1),
        ],
        hour,
        [teardrop, chaos, wisdom],
    );
    const chaosPrice = (23 + 24) / (23 * 300 + 24 * 400);
    expect(prices.get(chaos)).toBeCloseTo(chaosPrice, 12);
    expect(prices.get(teardrop)).toBeCloseTo(1000 * chaosPrice, 9);
    // Without trades in the 24 hours, an item has no rate.
    expect(prices.has(wisdom)).toBe(false);
});

it("returns an item's hourly divine price and range through a bridge and each pair's hourly rates", () => {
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
        {
            hour: hour - 3600,
            price: 2,
            currencyRates: { chaos: 1 / 300 },
            low: 1.8,
            high: 2.4,
            p25: null,
            p75: null,
            via: divine,
            units: 6,
        },
        // Through Chaos Orb, its pair's range scales by that orb's divine price.
        {
            hour,
            price: expect.closeTo(400 / 320, 12),
            currencyRates: { chaos: 1 / 320 },
            low: expect.closeTo(380 / 320, 12),
            high: expect.closeTo(410 / 320, 12),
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
        price: 1000,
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
            snapshot(divine, 1, chaos, 400, at),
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
    expect(row).toMatchObject({ price: 1000, via: { itemId: divine }, current: true });
    expect(row.history.filter((value) => value !== null)).toEqual([1000, 1000, 1000, 1000]);
    expect(row.change).toBe(0);
});

it("judges a low volume pair from the priced item's side, leaving its other side's price", () => {
    // Under a tenth of Chaos Orb's hours on the Exalted Orb pair, but all of Exalted Orb's.
    const rows = marketExchangeRows(
        [snapshot(divine, 1, chaos, 400), snapshot(exalted, 1, chaos, 2)],
        [
            daily(divine, 24, chaos, 9_600, today, today + 3600, 24),
            daily(exalted, 2, chaos, 4, today, today + 3600, 1),
        ],
        hour,
        describe,
        [],
        0,
        "poe2",
    );
    expect(byName(rows)).toMatchObject({
        "Chaos Orb": { price: 1 / 400, via: { itemId: divine } },
        "Exalted Orb": { price: expect.closeTo(2 / 400, 12), via: { itemId: chaos } },
    });
});

it("prices PoE 2's core currencies when Divine Orbs trade mostly for Chaos Orbs", () => {
    // Conquerors of Wraeclast on 2026-12-18 08:00 UTC: under a tenth of the Divine Orbs traded
    // went for Exalted Orbs, and under a tenth of the Chaos Orbs.
    const rows = byName(
        marketExchangeRows(
            [
                snapshot(divine, 13_559, exalted, 3_584_801),
                snapshot(chaos, 69_477, exalted, 961_600),
                snapshot(chaos, 2_859_721, divine, 141_297),
                snapshot(teardrop, 100, chaos, 500),
            ],
            [],
            hour,
            describe,
            [],
            0,
            "poe2",
        ),
    );
    const chaosPrice = 141_297 / 2_859_721;
    expect(rows).toMatchObject({
        "Divine Orb": { price: 1, current: true },
        "Exalted Orb": { price: 13_559 / 3_584_801, via: { itemId: divine }, current: true },
        "Chaos Orb": { price: chaosPrice, via: { itemId: divine }, current: true },
        "Tainted Divine Teardrop": {
            price: expect.closeTo(5 * chaosPrice, 12),
            via: { itemId: chaos },
            current: true,
        },
    });
});

it("keeps a core currency's own Divine Orb pair when all of its routes are low volume", () => {
    // Exalted and Chaos Orbs trade for each other; each has a Divine Orb pair under a tenth of that.
    const snapshots = [
        snapshot(exalted, 1_000_000, chaos, 100_000),
        snapshot(divine, 10, exalted, 4_000),
        snapshot(chaos, 2_000, divine, 50),
        snapshot(teardrop, 10, exalted, 500),
    ];
    const rows = byName(marketExchangeRows(snapshots, [], hour, describe, [], 0, "poe2"));
    expect(rows).toMatchObject({
        "Exalted Orb": { price: 10 / 4_000, via: { itemId: divine }, current: true },
        "Chaos Orb": { price: 50 / 2_000, via: { itemId: divine }, current: true },
        "Tainted Divine Teardrop": {
            price: expect.closeTo(50 * (10 / 4_000), 12),
            via: { itemId: exalted },
            current: true,
        },
    });
    const [point] = marketExchangeHistory(snapshots, teardrop, describe, "poe2").prices;
    expect(point).toMatchObject({ price: expect.closeTo(0.125, 12), via: exalted });
});

it("gives a pair's divine cost through Chaos Orbs when the other item has no Divine Orb pair", () => {
    const history = marketExchangeHistory(
        [
            snapshot(teardrop, 4, taintedExalted, 5),
            snapshot(taintedExalted, 1, chaos, 320),
            snapshot(divine, 1, chaos, 160),
        ],
        teardrop,
        describe,
    );
    // 1.25 Tainted Exalted Orbs at 320 chaos each, with 160 chaos per divine.
    expect(history.pairs).toMatchObject([
        { quoteId: taintedExalted, divine: expect.closeTo(2.5, 12) },
    ]);
    // A non-core pair still sets no price.
    expect(history.prices[0]).toMatchObject({ price: null, via: null });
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
                ...snapshot(teardrop, 100, chaos, 150),
                lowestRatio: { [teardrop]: 1, [chaos]: 1 },
                highestRatio: { [teardrop]: 1, [chaos]: 2 },
            },
            snapshot(divine, 1, chaos, 300),
        ],
        teardrop,
        describe,
    );
    const direct = marketExchangeIqr(1, 2, 1.5, 100);
    expect(history.pairs[0]!.hours[0]).toMatchObject(direct);
    const [point] = history.prices;
    expect(point!.p25).toBeCloseTo(direct.p25! / 300, 12);
    expect(point!.p75).toBeCloseTo(direct.p75! / 300, 12);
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
        "poe2",
    );
    expect(byName(rows)).toMatchObject({
        "Divine Orb": { price: 1, current: true },
        "Exalted Orb": { price: 1 / 400, via: { itemId: divine } },
        "Chaos Orb": { price: expect.closeTo(2 / 400, 12), via: { itemId: exalted } },
        "Scroll of Wisdom": { price: expect.closeTo(0.02 / 400, 12), via: { itemId: chaos } },
        "Tainted Divine Teardrop": { price: expect.closeTo(100 / 400, 12), via: { itemId: chaos } },
    });
});

it("returns an item's hourly divine price through chaos and exalted bridges", () => {
    const history = marketExchangeHistory(
        [
            snapshot(divine, 1, exalted, 400),
            snapshot(chaos, 10, exalted, 20),
            snapshot(wisdom, 100, chaos, 1),
        ],
        wisdom,
        describe,
        "poe2",
    );
    expect(history.prices).toEqual([
        {
            hour,
            price: expect.closeTo(0.02 / 400, 12),
            currencyRates: { exalted: 1 / 400, chaos: expect.closeTo(2 / 400, 12) },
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
        "poe2",
        "listed-and-traded",
        teardrop,
    );
    const row = rows.find((r) => r.itemId === teardrop)!;
    expect(row).toMatchObject({ price: expect.closeTo(1.6, 12), via: { itemId: chaos } });
    // The requested item has its trend in each of the game's other price currencies.
    expect(row.currencyTrends?.exalted?.hourly.at(-1)).toBeCloseTo(160, 9);
    expect(row.currencyTrends?.chaos?.hourly.at(-1)).toBeCloseTo(40, 9);
    expect(row.currencyTrends?.annul?.hourly.at(-1)).toBeCloseTo(3.2, 9);
    expect(rows.find((r) => r.itemId === chaos)?.currencyTrends).toBeUndefined();
    const history = marketExchangeHistory(snapshots, teardrop, describe, "poe2");
    expect(history.prices[0]).toMatchObject({
        price: expect.closeTo(1.6, 12),
        currencyRates: {
            exalted: 1 / 100,
            chaos: expect.closeTo(4 / 100, 12),
            annul: expect.closeTo(50 / 100, 12),
        },
        via: chaos,
    });
    expect(history.pairs.map((p) => [p.name, p.divine, p.lowVolume])).toEqual([
        ["Exalted Orb", expect.closeTo(1.8, 12), false],
        ["Chaos Orb", expect.closeTo(1.6, 12), false],
        ["Divine Orb", 1.9, false],
        ["Orb of Annulment", expect.closeTo(1, 12), true],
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
    const rows = marketExchangeRows(snapshots, [], hour, describe, [], 0, "poe2");
    // Exalted Orb reads its own Divine Orb pair, though the Chaos Orb route is cheaper.
    expect(byName(rows)["Exalted Orb"]).toMatchObject({ price: 0.01, via: { itemId: divine } });
    expect(byName(rows)["Chaos Orb"]).toMatchObject({ price: 0.04, via: { itemId: divine } });
    expect(byName(rows)["Tainted Divine Teardrop"]).toMatchObject({
        price: expect.closeTo(1.6, 12),
        via: { itemId: chaos },
    });
    const history = marketExchangeHistory(snapshots, teardrop, describe, "poe2");
    expect(history.prices[0]).toMatchObject({
        price: expect.closeTo(1.6, 12),
        currencyRates: { exalted: 0.01, chaos: 0.04 },
    });
    expect(history.pairs.find((p) => p.quoteId === chaos)?.divine).toBeCloseTo(1.6, 12);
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
