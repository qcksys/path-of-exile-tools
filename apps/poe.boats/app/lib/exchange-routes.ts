import { exchangeCurrencyId } from "@poe-tools/market";
import { z } from "zod";
import type { ExchangeHour } from "~/db/queries/exchange-snapshots.queries";
import { orbRatesSchema } from "~/lib/poe2-orb-rates";

export const exchangeRouteOptions = z.object({
    league: z.string().max(100).optional(),
    mode: z.enum(["loop", "compare"]).default("loop"),
    currency: z.enum(["exalted", "chaos", "divine"]).default("exalted"),
    amount: z.coerce.number().int().min(1).max(1_000_000).default(100),
    buffer: z.coerce.number().min(0).max(99).default(1),
    maxShare: z.coerce.number().positive().max(100).default(10),
    minWins: z.coerce.number().int().min(0).max(6).default(3),
    q: z.string().trim().max(100).default(""),
});
export type ExchangeRouteOptions = z.infer<typeof exchangeRouteOptions>;

const legSchema = z.object({
    itemId: z.string(),
    name: z.string(),
    amount: z.number().int().positive(),
    inputVolume: z.number().positive(),
    outputVolume: z.number().positive(),
    rate: z.number().positive(),
    low: z.number().positive().nullable(),
    high: z.number().positive().nullable(),
});
export const exchangeRouteResult = z.object({
    league: z.string(),
    orbRates: orbRatesSchema,
    latestHour: z.number(),
    pairCount: z.number(),
    total: z.number(),
    routes: z.array(
        z.object({
            legs: z.array(legSchema),
            direct: legSchema.nullable(),
            gain: z.number(),
            minReceive: z.number().int().positive(),
            percent: z.number(),
            share: z.number(),
            wins: z.number(),
            observed: z.number(),
            history: z
                .array(
                    z.object({
                        hour: z.number(),
                        gain: z.number().nullable(),
                        share: z.number().nullable(),
                        rates: z.array(z.number().positive().nullable()),
                    }),
                )
                .length(6),
        }),
    ),
});
export type ExchangeRouteResult = z.infer<typeof exchangeRouteResult>;

type Volume = Omit<z.infer<typeof legSchema>, "itemId" | "name" | "amount">;
type Pair = { marketId: string; hours: ExchangeHour[] };

function tradeOutput(input: number, numerator: number, denominator: number, buffer: number) {
    const output = Math.floor((input * numerator * (100 - buffer)) / (denominator * 100));
    return output >= 1 && Number.isSafeInteger(output) ? output : null;
}

/** A stress scenario uses the low on each buy and the high on the direct alternative. */
export function checkExchangeRoute(
    route: Pick<ExchangeRouteResult["routes"][number], "legs" | "direct">,
    amount: number,
    buffer: number,
    adverse: boolean,
) {
    let received = amount;
    let share = 0;
    for (const [i, leg] of route.legs.entries()) {
        const range = adverse ? leg.low : null;
        if (adverse && !range) return null;
        share = Math.max(share, received / leg.inputVolume);
        const output = tradeOutput(
            received,
            range ?? leg.outputVolume,
            range ? 1 : leg.inputVolume,
            buffer,
        );
        if (!output) return { failed: i + 1 } as const;
        received = output;
    }
    const { direct } = route;
    let baseline = amount;
    if (direct) {
        if (adverse && !direct.high) return null;
        share = Math.max(share, amount / direct.inputVolume);
        const output = tradeOutput(
            amount,
            adverse ? direct.high! : direct.outputVolume,
            adverse ? 1 : direct.inputVolume,
            buffer,
        );
        if (!output) return { failed: "direct" } as const;
        baseline = output;
    }
    return { received, gain: received - baseline, share: share * 100 };
}

export function findExchangeRoutes(
    pairs: Pair[],
    latestHour: number,
    options: ExchangeRouteOptions,
    describe: (id: string) => string | undefined,
) {
    const { mode, currency, amount, buffer, minWins, maxShare, q } = options;
    const start = exchangeCurrencyId(currency)!;
    const anchors = exchangeRouteOptions.shape.currency
        .unwrap()
        .options.map((c) => exchangeCurrencyId(c)!);
    const graph = new Map<string, Map<string, Map<number, Volume>>>();
    let pairCount = 0;
    function connect(from: string, to: string, hour: number, volume: Volume) {
        const next = graph.get(from) ?? new Map<string, Map<number, Volume>>();
        const trades = next.get(to) ?? new Map<number, Volume>();
        trades.set(hour, volume);
        next.set(to, trades);
        graph.set(from, next);
    }
    for (const { marketId, hours } of pairs) {
        const [a, b, extra] = marketId.split("|");
        if (!a || !b || extra || a === b || (!anchors.includes(a) && !anchors.includes(b)))
            continue;
        if (!describe(a) || !describe(b)) continue;
        for (const [hour, va, vb, la, lb, ha, hb] of hours) {
            if (!va || !vb || va < 0 || vb < 0) continue;
            if (hour === latestHour) pairCount++;
            const bounds = la && lb && ha && hb ? [lb / la, hb / ha] : null;
            const low = bounds ? Math.min(...bounds) : null;
            const high = bounds ? Math.max(...bounds) : null;
            connect(a, b, hour, { inputVolume: va, outputVolume: vb, rate: vb / va, low, high });
            connect(b, a, hour, {
                inputVolume: vb,
                outputVolume: va,
                rate: va / vb,
                low: high ? 1 / high : null,
                high: low ? 1 / low : null,
            });
        }
    }
    function trade(from: string, to: string, hour: number, input: number) {
        const pair = graph.get(from)?.get(to)?.get(hour);
        if (!pair) return null;
        const output = tradeOutput(input, pair.outputVolume, pair.inputVolume, buffer);
        if (!output) return null;
        return { itemId: to, name: describe(to)!, amount: output, ...pair };
    }
    function evaluate(first: string, second: string, hour: number) {
        const a = trade(start, first, hour, amount);
        if (!a) return null;
        const b = trade(first, second, hour, a.amount);
        if (!b) return null;
        const c =
            mode === "loop"
                ? trade(second, start, hour, b.amount)
                : trade(start, second, hour, amount);
        if (!c) return null;
        const share =
            100 *
            Math.max(
                amount / a.inputVolume,
                a.amount / b.inputVolume,
                (mode === "loop" ? b.amount : amount) / c.inputVolume,
            );
        const baseline = mode === "loop" ? amount : c.amount;
        const gain = (mode === "loop" ? c.amount : b.amount) - baseline;
        return {
            legs: mode === "loop" ? [a, b, c] : [a, b],
            direct: mode === "loop" ? null : c,
            gain,
            minReceive: baseline + 1,
            percent: (100 * gain) / baseline,
            share,
        };
    }
    const routes: ExchangeRouteResult["routes"] = [];
    const query = q.toLowerCase();
    for (const first of graph.get(start)?.keys() ?? []) {
        const isAnchor = anchors.includes(first);
        if (mode === "compare" && !isAnchor) continue;
        for (const second of graph.get(first)!.keys()) {
            if (second === start || (!isAnchor && !anchors.includes(second))) continue;
            if (query && ![first, second].some((id) => describe(id)!.toLowerCase().includes(query)))
                continue;
            const current = evaluate(first, second, latestHour);
            if (!current || current.share > maxShare || (minWins > 0 && current.gain <= 0))
                continue;
            const history = Array.from({ length: 6 }, (_, i) => {
                const hour = latestHour - (5 - i) * 3600;
                const result = hour === latestHour ? current : evaluate(first, second, hour);
                const rate = (from: string, to: string) =>
                    graph.get(from)?.get(to)?.get(hour)?.rate ?? null;
                return {
                    hour,
                    gain: result?.gain ?? null,
                    share: result?.share ?? null,
                    rates: [
                        rate(start, first),
                        rate(first, second),
                        mode === "loop" ? rate(second, start) : rate(start, second),
                    ],
                };
            });
            const wins = history.filter((p) => p.gain !== null && p.gain > 0).length;
            const observed = history.filter((p) => p.gain !== null).length;
            if (wins >= minWins) routes.push({ ...current, wins, observed, history });
        }
    }
    routes.sort(
        (a, b) =>
            b.percent - a.percent ||
            b.wins - a.wins ||
            a.share - b.share ||
            a.legs[0]!.itemId.localeCompare(b.legs[0]!.itemId) ||
            a.legs[1]!.itemId.localeCompare(b.legs[1]!.itemId),
    );
    return { latestHour, pairCount, total: routes.length, routes: routes.slice(0, 100) };
}
