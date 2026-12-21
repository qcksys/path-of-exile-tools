import { useMemo, useState } from "react";
import { CurrencyLabel } from "~/components/currency-label";
import { DataTable, dataTableColumns } from "~/components/data-table";
import { LocalTime } from "~/components/local-time";
import {
    type ExchangeDisplay,
    ExchangeItemName,
    ExchangePair,
    ExchangePrice,
    exchangePrice,
    exchangeTrend,
    MarketPriceTrends,
    useMarketDisplay,
} from "~/components/market-exchange";
import { MarketRecentSales } from "~/components/market-recent-sales";
import { Button } from "~/components/ui/button";
import { WatchButton } from "~/components/watch-lists";
import { MARKET_EXCHANGE_DAYS, type MarketExchangeListRow } from "~/lib/market-exchange";
import { marketCompactNumber as compact } from "~/lib/market-number";
import {
    type ChangeWindow,
    MARKET_PRICE_WINDOWS,
    type MarketPriceTrend,
    priceWindow,
} from "~/lib/market-price-change";
import { MARKET_PRICE_CURRENCIES, type MarketPriceRates } from "~/lib/market-price-currencies";

type Game = "poe1" | "poe2";

const column = dataTableColumns<MarketExchangeListRow & { trend: MarketPriceTrend }>();

function exchangeColumns(
    game: Game,
    display: ExchangeDisplay,
    rates: MarketPriceRates,
    itemLink: (itemId: string) => string,
    selected: ChangeWindow,
    trendCurrency: string,
) {
    return column.columns([
        column.accessor("name", {
            id: "item",
            header: "Item",
            sortDescFirst: false,
            meta: { filter: "text" },
            cell: ({ row: { original: row } }) => (
                <span className="inline-flex items-center gap-1">
                    <WatchButton
                        game={game}
                        entry={{ kind: "exchange", itemId: row.itemId, name: row.name }}
                    />
                    <ExchangeItemName
                        to={itemLink(row.itemId)}
                        itemId={row.itemId}
                        name={row.name}
                        game={game}
                        className="gap-3 font-medium text-primary hover:underline"
                    />
                </span>
            ),
        }),
        column.accessor((row) => row.price ?? undefined, {
            id: "price",
            header: "Value",
            sortDescFirst: true,
            sortUndefined: "last",
            enableColumnFilter: false,
            meta: { className: "tabular-nums" },
            cell: ({ row: { original: row } }) => {
                if (row.price === null)
                    return row.hour === null
                        ? `No trades in ${MARKET_EXCHANGE_DAYS} days`
                        : "No rate";
                return (
                    <>
                        <p
                            className={
                                row.current
                                    ? "whitespace-nowrap font-semibold"
                                    : "whitespace-nowrap text-muted-foreground"
                            }
                        >
                            <ExchangePrice
                                price={row.price}
                                rates={rates}
                                game={game}
                                itemsPerCurrency
                            />
                        </p>
                        {row.current ? null : (
                            <p className="text-xs text-muted-foreground">
                                Last traded{" "}
                                {row.hour === null ? "—" : <LocalTime at={row.hour * 1000} />}
                            </p>
                        )}
                        {row.via && row.via.itemId !== row.itemId ? (
                            <p className="whitespace-nowrap text-xs text-muted-foreground">
                                via{" "}
                                <ExchangeItemName
                                    itemId={row.via.itemId}
                                    name={row.via.name}
                                    game={game}
                                    className="gap-1"
                                    artClassName="size-4 rounded-none border-0 bg-transparent p-0"
                                />
                            </p>
                        ) : null}
                    </>
                );
            },
        }),
        column.accessor(
            (row) => {
                const change = row.trend[priceWindow(selected).key];
                return change === null ? undefined : 100 * change;
            },
            {
                id: "change",
                header: `Change % · ${selected}`,
                filterFn: "inNumberRange",
                sortDescFirst: true,
                sortUndefined: "last",
                meta: { filter: "range", rangeMin: -100 },
                cell: ({ row }) => (
                    <MarketPriceTrends
                        trend={row.original.trend}
                        selected={selected}
                        currency={trendCurrency}
                    />
                ),
            },
        ),
        column.accessor((row) => row.recentVolume.daily.reduce((sum, units) => sum + units, 0), {
            id: "traded",
            header: "Units traded",
            sortDescFirst: true,
            enableColumnFilter: false,
            cell: ({ row: { original: row } }) => (
                <MarketRecentSales sales={row.recentVolume} label="units traded" />
            ),
        }),
        column.accessor((row) => row.volume ?? undefined, {
            id: "volume",
            header: "Volume / hour",
            sortDescFirst: true,
            sortUndefined: "last",
            meta: { filter: "range", className: "tabular-nums" },
            cell: ({ getValue }) => {
                const volume = getValue();
                if (volume === undefined) return "—";
                const shown = exchangePrice(volume, rates, display, game);
                return (
                    <>
                        {compact(shown.amount)}{" "}
                        <CurrencyLabel currency={shown.currency} game={game} iconOnly />
                    </>
                );
            },
        }),
        column.display({
            id: "pair",
            header: "Most traded",
            cell: ({ row: { original: row } }) => <ExchangePair row={row} game={game} />,
        }),
    ]);
}

/**
 * Exchange items with their value (in the shared value display, see ExchangeDisplayPicker),
 * trend, volume and most traded pair.
 */
export function MarketExchangeTable({
    label,
    rows,
    game,
    rates,
    itemLink,
}: {
    label: string;
    rows: MarketExchangeListRow[];
    game: Game;
    rates: MarketPriceRates;
    itemLink: (itemId: string) => string;
}) {
    const [selected, setSelected] = useState<ChangeWindow>("3d");
    const [expanded, setExpanded] = useState(false);
    const [display] = useMarketDisplay();
    // Rows carry their trend in divines and in the game's second price currency.
    const trendCurrency = display === "divine" ? display : MARKET_PRICE_CURRENCIES[game][1];
    const { columns, data } = useMemo(
        () => ({
            columns: exchangeColumns(game, display, rates, itemLink, selected, trendCurrency),
            data: rows.map((row) => ({ ...row, trend: exchangeTrend(row, trendCurrency) })),
        }),
        [game, display, rates, itemLink, selected, rows, trendCurrency],
    );
    return (
        <>
            <fieldset className="flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs text-muted-foreground">
                <legend className="sr-only">Price change period</legend>
                Sort and filter change in{" "}
                {trendCurrency === "divine" ? "Divine Orbs" : trendCurrency} over
                {MARKET_PRICE_WINDOWS.map((w) => (
                    <Button
                        key={w.label}
                        type="button"
                        size="xs"
                        variant={selected === w.label ? "secondary" : "ghost"}
                        aria-pressed={selected === w.label}
                        onClick={() => setSelected(w.label)}
                    >
                        {w.label}
                    </Button>
                ))}
                <span>3d uses 6h blocks</span>
            </fieldset>
            <DataTable
                label={label}
                data={data}
                columns={columns}
                getRowId={(row) => row.itemId}
                limit={{ maxRows: 20, expanded, setExpanded }}
            />
        </>
    );
}
