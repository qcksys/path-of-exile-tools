import { useEffect, useState } from "react";
import { EChart } from "~/components/echart";
import { Button } from "~/components/ui/button";
import type { ChartOption } from "~/lib/echarts";
import { marketNumber } from "~/lib/market-number";
import {
    type RankingChartInput,
    type RankingChartResult,
    rankingChartResult,
} from "~/schemas/exchange-ranking";

const colors = ["var(--primary)", "var(--chart-2)", "var(--chart-5)", "var(--chart-4)"];
const format = (v: number | null | undefined) => (v == null ? "—" : marketNumber(v));
const change = (v: number) => `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;

function comparisonOption({ hours, series }: RankingChartResult, relative: boolean): ChartOption {
    return {
        animation: false,
        grid: { top: 12, right: 16, bottom: 30, left: 8, outerBoundsMode: "same" },
        tooltip: {
            trigger: "axis",
            renderMode: "richText",
            valueFormatter: (value) =>
                typeof value === "number"
                    ? relative
                        ? change(value)
                        : `${format(value)} Div`
                    : "—",
        },
        xAxis: {
            type: "category",
            data: hours.map((h) => `H${h}`),
            boundaryGap: false,
            axisLabel: { showMinLabel: true, showMaxLabel: true, hideOverlap: true },
        },
        yAxis: {
            type: "value",
            scale: true,
            axisLabel: { formatter: (value: number) => (relative ? change(value) : format(value)) },
        },
        series: series.map(({ league, prices }, i) => ({
            type: "line",
            name: league,
            color: colors[i],
            symbol: "circle",
            symbolSize: 5,
            showAllSymbol: true,
            lineStyle: { width: i === 0 ? 2.5 : 1.7, type: i === 0 ? "solid" : "dashed" },
            data: prices.map((value, j) => {
                const y = relative
                    ? value !== null && prices[0]
                        ? value / prices[0] - 1
                        : null
                    : value;
                return j === 0 || j === prices.length - 1
                    ? { value: y, symbolSize: 7 }
                    : { value: y, symbolSize: 0 };
            }),
            connectNulls: false,
        })),
    };
}

export function ExchangeRankingChart({ realm, league, hour, endHour, itemId }: RankingChartInput) {
    const [data, setData] = useState<RankingChartResult | null>(null);
    const [failed, setFailed] = useState(false);
    const [relative, setRelative] = useState(false);
    const [attempt, retry] = useState(0);
    const query = new URLSearchParams({
        realm,
        league,
        itemId,
        hour: String(hour),
        endHour: String(endHour),
    });
    const url = `/api/v1/market/rankings/chart?${query}`;
    useEffect(() => {
        const controller = new AbortController();
        if (attempt > 0) setFailed(false);
        setData(null);
        fetch(url, { signal: controller.signal })
            .then(async (response) => {
                if (!response.ok) throw Error();
                const result = rankingChartResult.parse(await response.json());
                if (!controller.signal.aborted) setData(result);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [url, attempt]);
    if (failed)
        return (
            <div role="alert">
                Couldn’t load price history.{" "}
                <Button size="xs" variant="outline" onClick={() => retry((x) => x + 1)}>
                    Retry
                </Button>
            </div>
        );
    if (!data)
        return (
            <p role="status" className="py-6 text-center text-muted-foreground">
                Loading league prices…
            </p>
        );
    if (!data.series.length) return <p>No prices for these hours.</p>;
    return (
        <div className="min-w-0 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">
                    League hours {hour} – {endHour}
                </h3>
                <div className="flex gap-1">
                    {["Divine", "Change %"].map((label, i) => (
                        <Button
                            type="button"
                            key={label}
                            size="xs"
                            variant={relative === !!i ? "secondary" : "ghost"}
                            aria-pressed={relative === !!i}
                            onClick={() => setRelative(!!i)}
                        >
                            {label}
                        </Button>
                    ))}
                </div>
            </div>
            <EChart
                className="h-56"
                option={comparisonOption(data, relative)}
                label={`League prices from hour ${hour} to ${endHour}, ${relative ? "change from start" : "in Divine Orbs"}`}
            />
            <table className="w-full text-right text-xs tabular-nums">
                <thead className="text-muted-foreground">
                    <tr>
                        <th className="text-left">League</th>
                        <th>H{hour} · Div</th>
                        <th>H{endHour} · Div</th>
                        <th>Change</th>
                    </tr>
                </thead>
                <tbody>
                    {data.series.map(({ league: name, prices }, i) => {
                        const a = prices[0],
                            b = prices.at(-1);
                        return (
                            <tr key={name} className="border-t">
                                <th className="py-1.5 text-left font-medium">
                                    <span
                                        className="mr-2 inline-block size-2 rounded-full"
                                        style={{ backgroundColor: colors[i] }}
                                    />
                                    {name}
                                </th>
                                <td>{format(a)}</td>
                                <td>{format(b)}</td>
                                <td>{a && b ? change(b / a - 1) : "—"}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
}
