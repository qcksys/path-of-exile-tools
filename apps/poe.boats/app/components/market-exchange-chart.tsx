import { useMemo } from "react";
import { EChart } from "~/components/echart";
import type { ChartOption } from "~/lib/echarts";
import { marketNumber } from "~/lib/market-number";

type Point = {
    hour: number;
    value: number | null;
    low: number | null;
    high: number | null;
    p25: number | null;
    p75: number | null;
    units: number;
};

const IQR_COLOR = "var(--chart-2)";
const LOWEST_NAME = "Lowest rate";
const IQR_NAME = "Estimated IQR";

function rangeSummary(point: Point | undefined, format: (value: number) => string) {
    if (!point || point.value === null) return "No rate";
    const details = [
        ...(point.low !== null && point.high !== null
            ? [`range ${format(point.low)}–${format(point.high)}`]
            : []),
        ...(point.p25 !== null && point.p75 !== null
            ? [`estimated interquartile ${format(point.p25)}–${format(point.p75)}`]
            : []),
    ];
    return `${format(point.value)}${details.length ? ` (${details.join(", ")})` : ""}`;
}

export function marketExchangeChartOption(
    points: Point[],
    valueName: string,
    unitsName: string,
    currency?: string,
): ChartOption | null {
    if (!points.length) return null;
    const format = (value: number) => marketNumber(value, currency);
    const ranged = (point: Point) => point.low !== null && point.high !== null;
    // The low-high band stacks the high - low width on an invisible low line.
    const band = {
        type: "line",
        stack: "range",
        symbol: "none",
        silent: true,
        connectNulls: false,
        lineStyle: { opacity: 0 },
        tooltip: { show: false },
    } as const;
    // The estimated interquartile band works the same way; both series share a legend entry.
    const iqrBand = {
        ...band,
        name: IQR_NAME,
        stack: "interquartile",
        color: IQR_COLOR,
    } as const;
    const hasIqr = points.some((point) => point.p25 !== null && point.p75 !== null);
    return {
        animation: false,
        grid: { left: 8, right: 8, top: 32, bottom: 40, outerBoundsMode: "same" },
        legend: {
            textStyle: { color: "var(--muted-foreground)" },
            data: [
                valueName,
                LOWEST_NAME,
                ...(hasIqr
                    ? [
                          {
                              name: IQR_NAME,
                              icon: "rect",
                              itemStyle: { color: IQR_COLOR, opacity: 0.35 },
                          },
                      ]
                    : []),
                unitsName,
            ],
            top: 0,
        },
        tooltip: { trigger: "axis" },
        // The date range: drag the slider's handles, or scroll and drag on the chart.
        dataZoom: [{ type: "inside" }, { type: "slider", height: 20, bottom: 8 }],
        xAxis: { type: "time" },
        yAxis: [
            {
                type: "value",
                scale: true,
                axisLabel: { formatter: format },
            },
            {
                type: "value",
                splitLine: { show: false },
                axisLabel: { formatter: (value: number) => marketNumber(value) },
            },
        ],
        series: [
            {
                type: "bar",
                name: unitsName,
                yAxisIndex: 1,
                itemStyle: { opacity: 0.35 },
                data: points.map(({ hour, units }) => [hour * 1000, units]),
                tooltip: { valueFormatter: (value) => marketNumber(Number(value)) },
            },
            {
                ...band,
                data: points.map((point) => [point.hour * 1000, ranged(point) ? point.low : null]),
            },
            {
                ...band,
                areaStyle: { opacity: 0.2 },
                data: points.map((point) => [
                    point.hour * 1000,
                    ranged(point) ? point.high! - point.low! : null,
                ]),
            },
            ...(hasIqr
                ? [
                      {
                          ...iqrBand,
                          data: points.map((point) => [point.hour * 1000, point.p25]),
                      },
                      {
                          ...iqrBand,
                          areaStyle: { opacity: 0.35 },
                          data: points.map((point) => [
                              point.hour * 1000,
                              point.p25 === null || point.p75 === null
                                  ? null
                                  : point.p75 - point.p25,
                          ]),
                      },
                  ]
                : []),
            {
                type: "line",
                name: LOWEST_NAME,
                color: IQR_COLOR,
                symbolSize: 3,
                lineStyle: { width: 1.5 },
                data: points.map(({ hour, low }) => [hour * 1000, low]),
                tooltip: {
                    valueFormatter: (value) => (value === null ? "—" : format(Number(value))),
                },
            },
            {
                type: "line",
                name: valueName,
                symbolSize: 4,
                lineStyle: { width: 2 },
                data: points.map(({ hour, value }) => [hour * 1000, value]),
                tooltip: {
                    valueFormatter: (_value, dataIndex) => rangeSummary(points[dataIndex], format),
                },
            },
        ],
    };
}

export function MarketExchangeChart({
    points,
    valueName,
    unitsName,
    currency,
}: {
    points: Point[];
    valueName: string;
    unitsName: string;
    currency?: string;
}) {
    const option = useMemo(
        () => marketExchangeChartOption(points, valueName, unitsName, currency),
        [points, valueName, unitsName, currency],
    );
    if (!option)
        return <p className="py-12 text-center text-muted-foreground">No trades in this period.</p>;
    return (
        <EChart
            option={option}
            label={`Hourly ${valueName.toLowerCase()} and lowest rate, with the lowest to highest rate traded in each hour shaded and an interquartile range estimated from those rates and the volume shaded inside it, and ${unitsName.toLowerCase()} as bars. Hours without trades are left out.`}
            className="h-72"
        />
    );
}
