import { z } from "zod";
import { marketFiltersSchema } from "~/schemas/market";

const leagueScope = marketFiltersSchema.pick({ realm: true, league: true });
const start = z.coerce.number().int().min(24).max(87600);
const end = z.coerce.number().int().min(25).max(87600);
const validRange = ({ hour, endHour }: { hour?: number; endHour?: number }) =>
    endHour === undefined || (hour !== undefined && endHour > hour);
const invalidRange = { message: "Choose an end hour after the start hour", path: ["endHour"] };

export const rankingInput = leagueScope
    .extend({
        days: z.enum(["1", "2", "3"]).default("1"),
        backtest: z
            .enum(["yes", "no"])
            .default("no")
            .describe(
                "Replay the same league hour in earlier seasons, using only then-known comparisons.",
            ),
        hour: start
            .optional()
            .describe("First league hour to compare, starting at 1. Omit for latest."),
        endHour: end.optional().describe("Last league hour. Overrides days and requires hour."),
    })
    .refine(validRange, invalidRange);

export const rankingChartInput = leagueScope
    .extend({
        league: z.string().min(1).max(100),
        hour: start,
        endHour: end,
        itemId: z
            .string()
            .regex(/^Metadata\/[Ii]tems\/[^|]+$/)
            .max(500),
    })
    .refine(validRange, invalidRange);
export const rankingChartResult = z.object({
    hours: z.array(z.number()),
    series: z.array(z.object({ league: z.string(), prices: z.array(z.number().nullable()) })),
});
export type RankingChartInput = z.infer<typeof rankingChartInput>;
export type RankingChartResult = z.infer<typeof rankingChartResult>;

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
