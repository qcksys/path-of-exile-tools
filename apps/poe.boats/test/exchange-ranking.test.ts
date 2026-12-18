import { describe, expect, it, vi } from "vite-plus/test";
import {
    comparisonSeasons,
    HOUR,
    type RankingBook,
    type RankingPair,
    rankExchange,
    rankingBook,
    rankingHours,
    rankingLine,
    replayStats,
} from "~/lib/exchange-ranking";
import { evaluateRanking, rankingSeasons } from "~/operations/exchange-ranking.server";
import { rankingChartInput, rankingInput, rankingResult } from "~/schemas/exchange-ranking";

const season = (league: string, start: number, length = 200) => ({
    league,
    firstHour: start * HOUR,
    latestHour: (start + length - 1) * HOUR,
});
const seasons = ["Seed", "One", "Two", "Three", "Now"].map((league, i) => season(league, i * 250));
const at = 1023 * HOUR;
const pair = (
    marketId: string,
    first: number,
    second: number,
    extra: Partial<RankingPair> = {},
): RankingPair => ({
    marketId,
    first,
    second,
    dayFirst: first * 4,
    daySecond: second * 4,
    hours: 6,
    latest: at,
    ...extra,
});
function book(price: number, volume = 100): RankingBook {
    return new Map([["gem", { price, volume, rate: price, quote: "div" }]]);
}
describe("short-term exchange rankings", () => {
    it("prices both pair directions and chooses by turnover converted to divines", () => {
        const prices = rankingBook(
            [
                pair("div|chaos", 10, 200),
                pair("chaos|gem", 600, 10, { lastFirst: 70, lastSecond: 1 }),
                pair("gem|div", 1, 2),
                pair("stale|div", 1, 2, { latest: at - 2 * HOUR }),
                pair("thin|div", 1, 2, { hours: 2 }),
                pair("no|div", 0, 10),
                pair("unknown|token", 1, 2),
                pair("future|div", 1, 100, { latest: at + HOUR }),
            ],
            at,
            "div",
            ["chaos"],
        );
        expect(prices.size).toBe(2);
        expect(prices.get("gem")).toEqual({
            price: 3,
            rate: 60,
            volume: 120,
            quote: "chaos",
            lastRate: 70,
        });
        expect(prices.get("chaos")?.price).toBe(0.05);
    });
    it("omits permanent leagues and keeps mode, age and prior outcomes separate", async () => {
        const target = seasons[4]!;
        const prior = await comparisonSeasons(
            [
                ...seasons,
                season("Hardcore Side", 890),
                season("HC Other", 900),
                season("Overlap", 990),
                season("Short", 820, 47),
            ],
            target,
            at,
            24 * HOUR,
            async () => book(1),
        );
        expect(prior.map((s) => s.league)).toEqual(["Three", "Two", "One"]);
        expect(
            rankingSeasons([
                season("Standard", 0),
                season("Hardcore", 1),
                season("Early Access", 10),
                season("First", 100),
            ])[0]?.latestHour,
        ).toBe(99 * HOUR);
    });
    it("skips market-wide gaps without replacing losing or missing individual items", async () => {
        const input = rankingInput.parse({ league: "Now", hour: 24, days: "7", timing: "no" });
        const load = async (league: string, t: number) => {
            const entry = (t / HOUR) % 250 === 23;
            if (league === "Three" && !entry) return book(2, 9);
            return book(league === "Two" && !entry ? 0.7 : 1);
        };
        const result = await evaluateRanking(input, seasons, at, load);
        expect(result.comparisons).toEqual(["Two", "One", "Seed"]);
        expect(result.rows[0]?.worst).toBeCloseTo(-0.3);
        expect(result.rows[0]?.passed).toBe(false);
        const other = new Map([["other", book(1).get("gem")!]]);
        const missing = await evaluateRanking(input, seasons, at, async (league, t) =>
            league === "Three" ? other : load(league, t),
        );
        expect(missing.comparisons).toEqual(["Three", "Two", "One"]);
        expect(missing.rows).toHaveLength(0);
    });
    it("requires liquidity at every endpoint, checks entry price and the weakest return", () => {
        const histories = [1.08, 1.3, 1.15].map((r, i) => ({
            league: String(i),
            entry: book(1, 10),
            exit: book(r, 10),
        }));
        expect(rankExchange(book(1, 99), histories)).toEqual([]);
        expect(rankExchange(book(1), histories.slice(0, 2))[0]?.passed).toBe(false);
        expect(rankExchange(book(3), histories)[0]?.checks.price).toBe(false);
        const [first] = rankExchange(book(1), histories);
        expect(first?.passed).toBe(true);
        expect(first?.median).toBeCloseTo(0.15);
        expect(first?.worst).toBeCloseTo(0.08);
        histories[0]!.exit = book(1.03);
        expect(rankExchange(book(1), histories)[0]?.checks.margin).toBe(false);
        histories[0]!.exit = book(1.2, 9);
        expect(rankExchange(book(1), histories)).toEqual([]);
    });
    it.each(["1", "2", "3"])(
        "freezes ranks before delayed buys and exits for %s days",
        async (days) => {
            const input = rankingInput.parse({ realm: "poe2", league: "Now", days });
            const end = at + Number(days) * 24 * HOUR;
            const load = vi.fn(async (league: string, h: number) => {
                if (league === "Now") return book(h === at ? 1 : h === at + 6 * HOUR ? 2 : 1.5);
                const prior = seasons.find((s) => s.league === league)!;
                return book(h - prior.firstHour === 23 * HOUR ? 1 : 1.25);
            });
            const live = await evaluateRanking(
                input,
                [...seasons.slice(0, 4), season("Now", 1000, 24)],
                at,
                load,
            );
            expect(load.mock.calls.every(([, h]) => h <= at)).toBe(true);
            expect(live.rows[0]).toMatchObject({ passed: true, actual: null });
            const replay = rankingResult.parse(
                await evaluateRanking(
                    { ...input, hour: 24, backtest: "yes" },
                    seasons,
                    end + 6 * HOUR,
                    load,
                ),
            );
            expect(replay.rows[0]).toMatchObject({
                ...live.rows[0],
                actual: -0.25,
                buy: 2,
                sell: 1.5,
            });
            expect(load).toHaveBeenCalledWith("Now", end + 6 * HOUR);
            expect(replay.backtests.map((b) => b.comparisons)).toEqual([0, 1, 2, 3]);
            expect(replay.backtests.at(-1)?.checked.priced).toBe(1);
            expect(replay.backtests[2]?.checked.selected).toBe(0);
            expect(replayStats([{ actual: null }, { actual: 0.1 }])).toMatchObject({
                selected: 2,
                priced: 1,
                wins: 1,
            });
        },
    );
    it("uses both custom endpoints for the ranking and each earlier league replay", async () => {
        const input = rankingInput.parse({ league: "Now", hour: 24, endHour: 65, backtest: "yes" });
        const load = vi.fn(async (_league: string, t: number) =>
            book((t / HOUR) % 250 === 23 ? 1 : 1.25),
        );
        const result = await evaluateRanking(input, seasons, at + 47 * HOUR, load);
        expect(result.rows[0]?.median).toBe(0.25);
        expect(result.settled).toBe(true);
        expect(load).toHaveBeenCalledWith("Three", (750 + 64) * HOUR);
        expect(load).toHaveBeenCalledWith("Three", (750 + 70) * HOUR);
        expect(load).toHaveBeenCalledWith("Now", at + 47 * HOUR);
        expect(result.backtests.at(-1)?.checked.priced).toBe(1);
        for (const range of [
            { endHour: 64 },
            { hour: 26, endHour: 26 },
            { hour: 26, endHour: 25 },
            { hour: 23, endHour: 27 },
        ]) {
            expect(rankingInput.safeParse(range).success).toBe(false);
        }
    });
    it("preserves the catalogue casing for PoE 2 gem charts", () => {
        const itemId = "Metadata/items/Gems/SkillGemStaffConsecrate";
        const input = { realm: "poe2", league: "Now", hour: 24, endHour: 31, itemId };
        expect(rankingChartInput.parse(input).itemId).toBe(itemId);
        expect(
            rankingChartInput.safeParse({ ...input, itemId: `${itemId}|${itemId}` }).success,
        ).toBe(false);
    });
    it("keeps exact chart endpoints and gaps, using only trades through each hour", () => {
        const hours = rankingHours(48, 1499);
        expect(hours[0]).toBe(48);
        expect(hours.at(-1)).toBe(1499);
        expect(hours.length).toBeLessThanOrEqual(241);
        expect(rankingHours(24, 26)).toEqual([24, 25, 26]);
        const rows = Array.from({ length: 7 }, (_, i) => ({
            hour: at + (i - 5) * HOUR,
            marketId: "gem|div",
            a: 100,
            b: i === 6 ? 250 : 100,
        }));
        expect(
            rankingLine(rows, [at - 5 * HOUR, at, at + HOUR, at + 3 * HOUR], "gem", "div", [
                "chaos",
            ]),
        ).toEqual([null, 1, 1.25, null]);
    });
    it("checks weekly entry timing before sorting, with missing and losing windows failing", async () => {
        const input = rankingInput.parse({ league: "Now", hour: 24, days: "7" });
        const prices = async (_league: string, t: number): Promise<RankingBook> => {
            const exit = t % (250 * HOUR) > 23 * HOUR;
            return new Map(
                ["loss", "gap", "winner", "best"].map((id, i) => [
                    id,
                    { price: exit ? 1.5 - i * 0.05 : 1, volume: 200, quote: "div", rate: 1 },
                ]),
            );
        };
        const loader = vi.fn(
            async () =>
                new Map([
                    ["loss", [0.1, 0.2, 0.3, -0.01]],
                    ["gap", [0.2, null, 0.3, 0.4]],
                    ["best", [0.35, 0.3, 0.32, 0.4]],
                    ["winner", [0.19, 0.17, 0.21, 0.23]],
                ]),
        );
        const result = rankingResult.parse(
            await evaluateRanking(input, seasons, at, prices, loader),
        );
        expect(result.timingOffsets).toEqual([-12, -6, 0, 6]);
        expect(result.rows.map((r) => r.itemId)).toEqual(["best", "winner", "loss", "gap"]);
        expect(result.rows.map((r) => r.passed)).toEqual([true, true, false, false]);
        expect(result.rows[0]?.timing).toMatchObject({ priced: 12, wins: 12, worst: 0.3 });
        expect(result.rows[2]?.timing).toMatchObject({ priced: 12, wins: 9, worst: -0.01 });
        expect(result.rows[3]?.timing).toMatchObject({ priced: 9, wins: 9, worst: null });
        expect(loader).toHaveBeenCalledWith(
            seasons[3],
            773 * HOUR,
            168 * HOUR,
            at,
            expect.any(Array),
        );
        expect(loader).toHaveBeenCalledTimes(3);
        const plain = await evaluateRanking(
            { ...input, timing: "no" },
            seasons,
            at,
            prices,
            loader,
        );
        expect(plain.rows[0]?.itemId).toBe("loss");
        expect(plain.timingOffsets).toBeUndefined();
        expect(loader).toHaveBeenCalledTimes(3);
        const custom = await evaluateRanking(
            { ...input, days: "1", endHour: 192 },
            seasons,
            at,
            prices,
            loader,
        );
        expect(custom.rows).toEqual(result.rows);
        expect(rankingInput.safeParse({ days: "6" }).success).toBe(false);
        expect(rankingInput.safeParse({ timing: "invalid" }).success).toBe(false);
    });
    it("reports gaps and stale selections without using future data", async () => {
        const input = rankingInput.parse({ league: "Now" });
        const load = vi.fn(async () => book(1));
        expect((await evaluateRanking({ ...input, hour: 201 }, seasons, at, load)).status).toBe(
            "unavailable",
        );
        expect(load).not.toHaveBeenCalled();
        expect((await evaluateRanking(input, seasons, 1300 * HOUR, load)).status).toBe("stale");
        expect(replayStats([{ actual: null }]).net).toBeNull();
    });
});
