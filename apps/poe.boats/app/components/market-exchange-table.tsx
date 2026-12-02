import { useMemo } from "react";
import { CurrencyLabel } from "~/components/currency-label";
import { DataTable, dataTableColumns } from "~/components/data-table";
import { LocalTime } from "~/components/local-time";
import {
    ExchangeItemName,
    ExchangePair,
    ExchangePrice,
    exchangeTrend,
    MarketPriceChanges,
} from "~/components/market-exchange";
import { MarketRecentSales } from "~/components/market-recent-sales";
import { WatchButton } from "~/components/watch-lists";
import {
    MARKET_EXCHANGE_DAYS,
    type MarketExchangeListRow,
    type MarketExchangeUnit,
    marketExchangeUnitId,
} from "~/lib/market-exchange";
import { marketCompactNumber as compact } from "~/lib/market-number";
import type { MarketPriceRates } from "~/lib/market-price-currencies";

type Game = "poe1" | "poe2";

const column = dataTableColumns<MarketExchangeListRow>();

function exchangeColumns(
    game: Game,
    unit: MarketExchangeUnit,
    rates: MarketPriceRates,
    itemLink: (itemId: string) => string,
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
                        <p className={row.current ? "font-semibold" : "text-muted-foreground"}>
                            <ExchangePrice
                                price={row.price}
                                rates={rates}
                                game={game}
                                itemsPerCurrency
                            />
                        </p>
                        <MarketPriceChanges trend={exchangeTrend(row)} />
                        {row.current ? null : (
                            <p className="text-xs text-muted-foreground">
                                Last traded{" "}
                                {row.hour === null ? "—" : <LocalTime at={row.hour * 1000} />}
                            </p>
                        )}
                        {row.via && row.via.itemId !== marketExchangeUnitId(unit) ? (
                            <p className="text-xs text-muted-foreground">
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
                return volume === undefined ? (
                    "—"
                ) : (
                    <>
                        {compact(volume)} <CurrencyLabel currency={unit} game={game} iconOnly />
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
    unit,
    rates,
    itemLink,
}: {
    label: string;
    rows: MarketExchangeListRow[];
    game: Game;
    unit: MarketExchangeUnit;
    rates: MarketPriceRates;
    itemLink: (itemId: string) => string;
}) {
    const columns = useMemo(
        () => exchangeColumns(game, unit, rates, itemLink),
        [game, unit, rates, itemLink],
    );
    return <DataTable label={label} data={rows} columns={columns} getRowId={(row) => row.itemId} />;
}
