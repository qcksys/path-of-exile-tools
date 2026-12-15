import { exchangeCurrencyId } from "@poe-tools/market";
import { describe, expect, it } from "vite-plus/test";
import type { ExchangeHour } from "~/db/queries/exchange-snapshots.queries";
import {
    checkExchangeRoute,
    exchangeRouteOptions,
    findExchangeRoutes,
} from "~/lib/exchange-routes";

const ex = exchangeCurrencyId("exalted")!;
const chaos = exchangeCurrencyId("chaos")!;
const item = "Metadata/Items/Currency/ConquerorsReforgeWeaponLow";
const names = new Map([
    [ex, "Exalted Orb"],
    [chaos, "Chaos Orb"],
    [item, "Crimson Iron"],
]);
const latest = 21600;
function pair(a: string, b: string, x: number, y: number, hours = [latest, 18000, 14400]) {
    return {
        marketId: `${a}|${b}`,
        hours: hours.map((hour): ExchangeHour => [hour, x, y, null, null, null, null]),
    };
}
const pairs = [
    pair(ex, chaos, 1000, 2000),
    pair(item, chaos, 1000, 2000),
    pair(item, ex, 1000, 1500),
];
function scan(overrides = {}, data = pairs) {
    return findExchangeRoutes(
        data,
        latest,
        exchangeRouteOptions.parse({ buffer: 0, ...overrides }),
        (id) => names.get(id),
    );
}
describe("PoE 2 exchange routes", () => {
    it("uses actual traded units in either pair order and the largest leg's volume share", () => {
        const { routes, total } = scan();
        expect(total).toBe(1);
        expect(routes[0]).toMatchObject({
            minReceive: 101,
            gain: 50,
            percent: 50,
            wins: 3,
            observed: 3,
            share: 10,
            direct: null,
        });
        expect(routes[0]!.legs.map((l) => [l.name, l.amount])).toEqual([
            ["Chaos Orb", 200],
            ["Crimson Iron", 100],
            ["Exalted Orb", 150],
        ]);
        expect(scan({ maxShare: 9.99 }).routes).toEqual([]);
        expect(scan({ amount: 101 }).routes).toEqual([]);
        expect(scan({ minWins: 4 }).routes).toEqual([]);
        expect(scan({ q: "IRON" }).total).toBe(1);
        expect(scan({ q: "rune" }).total).toBe(0);
    });
    it("buffers and rounds down each trade, including the direct alternative", () => {
        const { routes } = scan({ mode: "compare", buffer: 1 });
        expect(routes[0]).toMatchObject({
            gain: 32,
            direct: { amount: 66, name: "Crimson Iron" },
            legs: [{ amount: 198 }, { amount: 98 }],
        });
        expect(scan({ buffer: 1 }).routes[0]!.legs.map((l) => l.amount)).toEqual([198, 98, 145]);
        expect(scan({ amount: 1, mode: "compare" }).total).toBe(0);
        expect(scan({ minWins: 0 }).routes.map((r) => r.gain)).toEqual([50, -34]);
    });
    it("never combines different hours, missing sides or zero-volume pairs", () => {
        const rest = pairs.slice(1);
        for (const other of [
            pair(ex, chaos, 1000, 2000, [18000]),
            pair(ex, chaos, 0, 1000),
            pair(ex, chaos, 1000, 0),
        ])
            expect(scan({ minWins: 0 }, [...rest, other]).total).toBe(0);
        expect(
            scan({ minWins: 0 }, [...rest, pair(ex, chaos, 1000, 2000, [latest, 3600, 0])])
                .routes[0]?.observed,
        ).toBe(1);
    });
    it("keeps six aligned hourly observations and reverses both ends of each price range", () => {
        const data = pairs.map(({ marketId, hours }, i) => ({
            marketId,
            hours: hours.map(
                ([hour, x, y]): ExchangeHour =>
                    i === 2 ? [hour, x, y, 1, 2, 1, 1] : [hour, x, y, 2, 3, 2, 5],
            ),
        }));
        const loop = scan({}, data).routes[0]!;
        expect(loop.history.map((h) => h.gain)).toEqual([null, null, null, 50, 50, 50]);
        expect(loop.history.at(-1)).toEqual({
            hour: latest,
            gain: 50,
            share: 10,
            rates: [2, 0.5, 1.5],
        });
        expect(loop.legs[1]).toMatchObject({ low: 0.4, high: 2 / 3 });
        expect(checkExchangeRoute(loop, 100, 0, true)).toMatchObject({ received: 60, gain: -40 });
        expect(checkExchangeRoute(loop, 100, 1, false)).toMatchObject({ received: 145, gain: 45 });
        expect(checkExchangeRoute(loop, 100, 99, true)).toEqual({ failed: 2 });
        const compare = scan({ mode: "compare" }, data).routes[0]!;
        expect(compare.history.at(-1)?.rates).toEqual([2, 0.5, 2 / 3]);
        expect(checkExchangeRoute(compare, 100, 0, true)).toMatchObject({
            received: 60,
            gain: -40,
        });
        data[1]!.hours[0]![3] = null;
        expect(checkExchangeRoute(scan({}, data).routes[0]!, 100, 0, true)).toBeNull();
    });
    it("validates amount, share, history threshold and allowance", () => {
        for (const invalid of [
            { amount: 0 },
            { amount: 1.1 },
            { maxShare: 101 },
            { buffer: 100 },
            { minWins: 7 },
            { currency: "mirror" },
        ])
            expect(exchangeRouteOptions.safeParse(invalid).success).toBe(false);
    });
});
