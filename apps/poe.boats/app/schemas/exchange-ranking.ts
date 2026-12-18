import { z } from "zod";
import { marketFiltersSchema } from "~/schemas/market";

export const rankingInput = marketFiltersSchema.pick({ realm: true, league: true }).extend({
    days: z.enum(["1", "2", "3"]).default("1"),
    backtest: z
        .enum(["yes", "no"])
        .default("no")
        .describe(
            "Replay the same league hour in earlier seasons, using only then-known comparisons.",
        ),
    hour: z.coerce
        .number()
        .int()
        .min(24)
        .max(87600)
        .optional()
        .describe(
            "Completed hours since the first exchange observation, 1-based. Omit for latest.",
        ),
});

const rankingSeason = z.object({
    league: z.string(),
    firstHour: z.number(),
    latestHour: z.number(),
});
const replayStats = z.object({
    selected: z.number(),
    priced: z.number(),
    wins: z.number(),
    net: z.number().nullable(),
});
export const rankingResult = z.object({
    seasons: z.array(rankingSeason),
    league: z.string(),
    at: z.number().nullable(),
    comparisons: z.array(z.string()),
    liquid: z.number(),
    status: z.enum(["live", "replay", "stale", "unavailable"]),
    settled: z.boolean(),
    backtests: z.array(
        z.object({
            league: z.string(),
            comparisons: z.number(),
            original: replayStats,
            checked: replayStats,
            market: replayStats,
        }),
    ),
    rows: z.array(
        z.object({
            itemId: z.string(),
            name: z.string(),
            category: z.string(),
            price: z.number(),
            rate: z.number(),
            lastRate: z.number().nullable(),
            quote: z.string(),
            quoteName: z.string(),
            volume: z.number(),
            worst: z.number(),
            median: z.number(),
            relative: z.number(),
            samples: z.array(
                z.object({
                    league: z.string(),
                    entry: z.number(),
                    exit: z.number(),
                    change: z.number(),
                }),
            ),
            checks: z.object({ history: z.boolean(), price: z.boolean(), margin: z.boolean() }),
            passed: z.boolean(),
            actual: z.number().nullable(),
            buy: z.number().nullable(),
            sell: z.number().nullable(),
        }),
    ),
});

export type RankingInput = z.infer<typeof rankingInput>;
export type RankingResult = z.infer<typeof rankingResult>;
