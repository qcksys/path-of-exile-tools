import { type ReactNode, useMemo, useState } from "react";
import { Link } from "react-router";
import { CurrencyLabel } from "~/components/currency-label";
import { LocalTime } from "~/components/local-time";
import {
    EXCHANGE_UNIT_NAMES,
    ExchangeItemName,
    ExchangePair,
    ExchangePrice,
    exchangeTrend,
    MarketPriceTrends,
    useMarketDisplay,
} from "~/components/market-exchange";
import { MarketExchangeChart } from "~/components/market-exchange-chart";
import { MarketDetailFilters } from "~/components/market-form";
import { Button } from "~/components/ui/button";
import { NativeSelect } from "~/components/ui/native-select";
import { WatchButton } from "~/components/watch-lists";
import type { getMarketExchangeItem } from "~/db/queries/market.queries";
import { DIVINE, MARKET_EXCHANGE_DAYS, type MarketExchangeRow } from "~/lib/market-exchange";
import { marketCompactNumber as compact, marketNumber as number } from "~/lib/market-number";
import {
    MARKET_PRICE_CURRENCIES,
    MARKET_PRICE_CURRENCY_NAMES,
    type MarketPriceCurrency,
} from "~/lib/market-price-currencies";

type ExchangeItemData = Awaited<ReturnType<typeof getMarketExchangeItem>>;

const PRICE_SERIES = "price";

/** An exchange item's summary, hourly price chart and pairs, in either game's exchange unit. */
export function MarketExchangeItem({
    data: { item, priceRates, historyJson, latestHour, unit, seasons },
    league,
    days,
    realm,
    game,
    categoryLabel,
    backTo,
}: {
    data: Omit<ExchangeItemData, "history"> & { item: MarketExchangeRow; historyJson: string };
    league: string;
    days: string;
    /** PoE 1's realm; PoE 2 has one. */
    realm?: string;
    game: "poe1" | "poe2";
    categoryLabel: string;
    backTo: string;
}) {
    // One JSON string lets React Router serialize the page without visiting every chart point.
    const history = useMemo<ExchangeItemData["history"]>(
        () => JSON.parse(historyJson),
        [historyJson],
    );
    const [series, setSeries] = useState(PRICE_SERIES);
    const [showLowVolume, setShowLowVolume] = useState(false);
    const unitName = EXCHANGE_UNIT_NAMES[unit].replace(/ Orb$/, "");
    const [display, setDisplay] = useMarketDisplay();
    const available = MARKET_PRICE_CURRENCIES[game].filter(
        (c) =>
            c === unit ||
            priceRates[c] ||
            history.prices.some((p) => (c === "divine" ? p.divineRate : p.currencyRates?.[c])),
    );
    const currency = display === "adaptive" || !available.includes(display) ? unit : display;
    const comparison = MARKET_PRICE_CURRENCY_NAMES[currency].replace(/ Orb$/, "");
    const trend = item.currencyTrends?.[currency] ?? exchangeTrend(item, currency === "divine");
    const activePairs = history.pairs.filter(
        (entry) => !entry.lowVolume || entry.quoteId === item.via?.itemId,
    );
    const lowVolumeCount = history.pairs.length - activePairs.length;
    const pairs = showLowVolume ? history.pairs : activePairs;
    const pair = pairs.find((entry) => entry.quoteId === series);
    const shownSeries = pair?.quoteId ?? PRICE_SERIES;
    const points = pair
        ? pair.hours.map(({ rate, ...point }) => ({ ...point, value: rate }))
        : history.prices.map(({ price, divineRate, currencyRates, ...point }) => {
              const rate =
                  currency === unit
                      ? 1
                      : currency === "divine"
                        ? divineRate
                        : currencyRates?.[currency];
              const convert = (value: number | null) =>
                  rate && value !== null ? value / rate : null;
              return {
                  ...point,
                  value: convert(price),
                  low: convert(point.low),
                  high: convert(point.high),
                  p25: convert(point.p25),
                  p75: convert(point.p75),
              };
          });
    const summary = (label: ReactNode, value: ReactNode, detail?: ReactNode) => (
        <div className="rounded-lg border border-border p-3">
            <p className="text-xs text-muted-foreground">{label}</p>
            <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
            {detail ? <div className="text-xs text-muted-foreground">{detail}</div> : null}
        </div>
    );
    return (
        <>
            <MarketDetailFilters
                league={league}
                days={days}
                seasons={seasons}
                realm={realm}
                game={game}
            />
            <section
                aria-label="Exchange item"
                className="space-y-5 rounded-xl border border-border bg-card p-5"
            >
                <div>
                    <Link to={backTo} className="text-sm text-muted-foreground underline">
                        ← Back to markets
                    </Link>
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                        <h2 className="text-2xl font-semibold" aria-label={item.name}>
                            <ExchangeItemName
                                itemId={item.itemId}
                                name={item.name}
                                game={game}
                                className="gap-3"
                                artClassName="size-16"
                            />
                        </h2>
                        <WatchButton
                            game={game}
                            entry={{ kind: "exchange", itemId: item.itemId, name: item.name }}
                        />
                    </div>
                    <p className="text-sm text-muted-foreground">
                        {categoryLabel} · {league} · Currency exchange · Data through{" "}
                        <LocalTime at={latestHour * 1000} />
                    </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {summary(
                        "Value",
                        item.price === null ? (
                            item.hour === null ? (
                                `No trades in ${MARKET_EXCHANGE_DAYS} days`
                            ) : (
                                "No rate"
                            )
                        ) : (
                            <ExchangePrice
                                price={item.price}
                                rates={priceRates}
                                game={game}
                                itemsPerCurrency
                            />
                        ),
                        <>
                            {item.price === null ? null : item.current ? (
                                "Traded in the latest hour"
                            ) : (
                                <>
                                    Last traded{" "}
                                    {item.hour === null ? "—" : <LocalTime at={item.hour * 1000} />}
                                </>
                            )}
                            {item.via && item.via.itemId !== item.itemId && (
                                <span className="mt-0.5 block whitespace-nowrap">
                                    via{" "}
                                    <ExchangeItemName
                                        itemId={item.via.itemId}
                                        name={item.via.name}
                                        game={game}
                                        artClassName="size-4 border-0 bg-transparent"
                                    />
                                </span>
                            )}
                        </>,
                    )}
                    {summary(
                        <span className="inline-flex items-center gap-1">
                            <span>Price change</span> ·
                            <NativeSelect
                                aria-label="Chart currency"
                                value={currency}
                                onChange={(e) => {
                                    setDisplay(e.target.value as MarketPriceCurrency);
                                    setSeries(PRICE_SERIES);
                                }}
                                className="h-6 cursor-pointer border-none bg-transparent p-0 font-medium text-foreground"
                            >
                                {available.map((c) => (
                                    <option value={c} key={c}>
                                        {MARKET_PRICE_CURRENCY_NAMES[c].replace(/ Orb$/, "")}
                                    </option>
                                ))}
                            </NativeSelect>
                        </span>,
                        <section aria-label="Price change">
                            <MarketPriceTrends trend={trend} currency={currency} />
                        </section>,
                    )}
                    {summary(
                        "Volume / hour",
                        item.volume === null ? (
                            "—"
                        ) : (
                            <>
                                {compact(item.volume)}{" "}
                                <CurrencyLabel currency={unit} game={game} iconOnly />
                            </>
                        ),
                        `${unitName} value, averaged over ${MARKET_EXCHANGE_DAYS} days`,
                    )}
                    {summary("Most traded", <ExchangePair row={item} game={game} />)}
                </div>
                <section aria-label="Price history" className="space-y-3">
                    <h3 className="text-sm font-semibold">
                        Hourly price history{" "}
                        <span className="font-normal text-muted-foreground">
                            · last {days} days
                        </span>
                    </h3>
                    <div className="flex flex-wrap gap-2 text-sm">
                        {[
                            { id: PRICE_SERIES, label: `${comparison} value` },
                            ...pairs.map((entry) => ({
                                id: entry.quoteId,
                                label: `${entry.name} per ${item.name}`,
                            })),
                        ].map((option) => (
                            <Button
                                key={option.id}
                                type="button"
                                size="sm"
                                variant={shownSeries === option.id ? "secondary" : "outline"}
                                aria-pressed={shownSeries === option.id}
                                onClick={() => setSeries(option.id)}
                                className="rounded-full"
                            >
                                {option.label}
                            </Button>
                        ))}
                    </div>
                    <MarketExchangeChart
                        points={points}
                        currency={
                            (pair ? pair.quoteId === DIVINE : currency === "divine")
                                ? "divine"
                                : undefined
                        }
                        valueName={pair ? `${pair.name} per unit` : `${comparison} per unit`}
                        unitsName="Units traded"
                    />
                </section>
                {history.pairs.length ? (
                    <section aria-label="Exchange pairs" className="space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h3 className="text-sm font-semibold">Pairs</h3>
                            {lowVolumeCount ? (
                                <Button
                                    type="button"
                                    size="xs"
                                    variant={showLowVolume ? "secondary" : "ghost"}
                                    aria-pressed={showLowVolume}
                                    title="Below 10% of the busiest core pair by traded hours or item units"
                                    onClick={() => setShowLowVolume(!showLowVolume)}
                                >
                                    {showLowVolume ? "Hide" : "Show"} low volume pairs (
                                    {lowVolumeCount})
                                </Button>
                            ) : null}
                        </div>
                        <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                                <thead className="text-left text-xs text-muted-foreground">
                                    <tr>
                                        <th className="py-2 font-medium">Traded against</th>
                                        <th className="py-2 font-medium">Newest hourly rate</th>
                                        <th className="px-3 py-2 text-right font-medium">
                                            Divine / item
                                        </th>
                                        <th className="py-2 text-right font-medium">
                                            Units traded
                                        </th>
                                        <th className="py-2 text-right font-medium">Last traded</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {pairs.map((entry) => {
                                        const newest = entry.hours.at(-1)!;
                                        const source = item.via?.itemId === entry.quoteId;
                                        return (
                                            <tr
                                                key={entry.quoteId}
                                                className={
                                                    source
                                                        ? "border-t border-border bg-primary/5"
                                                        : "border-t border-border"
                                                }
                                            >
                                                <td className="py-2">
                                                    <WatchButton
                                                        game={game}
                                                        entry={{
                                                            kind: "pair",
                                                            itemId: item.itemId,
                                                            quoteId: entry.quoteId,
                                                            name: item.name,
                                                            quoteName: entry.name,
                                                        }}
                                                        className="mr-1 align-middle"
                                                    />
                                                    <ExchangeItemName
                                                        itemId={entry.quoteId}
                                                        name={entry.name}
                                                        game={game}
                                                        artClassName="size-6 rounded-none border-0 bg-transparent p-0"
                                                    />
                                                    {source ? (
                                                        <span className="ml-2 text-xs font-semibold text-primary">
                                                            {item.current
                                                                ? "Value source"
                                                                : "Daily source"}
                                                        </span>
                                                    ) : entry.lowVolume ? (
                                                        <span className="ml-2 text-xs text-muted-foreground">
                                                            Low volume
                                                        </span>
                                                    ) : null}
                                                </td>
                                                <td className="py-2 tabular-nums">
                                                    <ExchangePair
                                                        row={{
                                                            itemId: item.itemId,
                                                            name: item.name,
                                                            pair: {
                                                                quoteId: entry.quoteId,
                                                                name: entry.name,
                                                                rate: newest.rate,
                                                            },
                                                        }}
                                                        game={game}
                                                    />
                                                </td>
                                                <td className="px-3 py-2 text-right tabular-nums">
                                                    {entry.divine == null
                                                        ? "—"
                                                        : number(entry.divine)}
                                                </td>
                                                <td className="py-2 text-right tabular-nums">
                                                    {number(
                                                        entry.hours.reduce(
                                                            (sum, point) => sum + point.units,
                                                            0,
                                                        ),
                                                    )}
                                                </td>
                                                <td className="py-2 text-right text-xs text-muted-foreground sm:whitespace-nowrap">
                                                    <LocalTime at={newest.hour * 1000} />
                                                </td>
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </section>
                ) : null}
            </section>
        </>
    );
}
