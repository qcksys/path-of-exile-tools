import type { ReactNode } from "react";
import { Link } from "react-router";
import { dataTableColumns } from "~/components/data-table";
import { ItemTooltip, type TooltipItem } from "~/components/item-tooltip";
import { LocalTime } from "~/components/local-time";
import { MarketPriceTrends } from "~/components/market-exchange";
import { MarketListingPrices } from "~/components/market-listing-price";
import { MarketRecentSales } from "~/components/market-recent-sales";
import { WatchButton } from "~/components/watch-lists";
import type { MarketPriceSummary } from "~/db/schema/stash.unique-hourly";
import { marketShownAsk } from "~/lib/market-listing-prices";
import { marketNumber as number } from "~/lib/market-number";
import { type MarketPriceTrend, priceWindow } from "~/lib/market-price-change";
import type { MarketPriceRates } from "~/lib/market-price-currencies";
import type { MarketFilters } from "~/schemas/market";
import type { WatchEntry } from "~/schemas/watch-lists";

type Game = "poe1" | "poe2";

export type MarketListPrices = { chaosRates: Record<string, number>; rates: MarketPriceRates };

type MarketListRow = TooltipItem & {
    prices: Record<string, Pick<MarketPriceSummary, "count" | "min" | "median" | "max">> | null;
    listingCount: number;
    uniqueSellers: number;
    hour: number;
    /** In the filters' price currency. */
    priceTrend: MarketPriceTrend;
};

/** How a list shows its rows' items. */
export type MarketListColumnSettings<Row> = {
    itemText: (row: Row) => string;
    item: (row: Row) => { name: string; to: string; art: ReactNode; details: ReactNode };
    sales: (row: Row) => {
        period: number;
        pending: number;
        recent: { hourly: number[]; daily: number[] };
    };
    /** Text columns after the item, such as a Chronicle's Apex, room and Soul Core chance. */
    fields?: readonly MarketListField<Row>[];
    /** The watch-list entry of a row, which buttons beside its item add to lists. */
    watch?: (row: Row) => WatchEntry;
};

/**
 * A column of text the list shows but does not sort by, since the server pages it. With
 * `options`, it filters by them; its `id` then names the URL parameter the server filters by.
 */
export type MarketListField<Row> = {
    id: string;
    header: string;
    value: (row: Row) => string | undefined;
    options?: readonly (readonly [value: string, label: string])[];
};

export function marketListColumns<Row extends MarketListRow>(
    filters: MarketFilters,
    game: Game,
    { chaosRates, rates }: MarketListPrices,
    { itemText, item, sales, fields = [], watch }: MarketListColumnSettings<Row>,
) {
    const column = dataTableColumns<Row>();
    const fieldColumns = fields.map(({ id, header, value, options }) =>
        column.accessor(value, {
            id,
            header,
            enableSorting: false,
            enableColumnFilter: options !== undefined,
            meta: options ? { filter: "select", options } : {},
            cell: ({ getValue }) => getValue() ?? <span className="text-muted-foreground">—</span>,
        }),
    );
    return column.columns([
        column.accessor(itemText, {
            id: "item",
            header: "Item / variant",
            sortDescFirst: false,
            meta: { filter: "text" },
            cell: ({ row: { original: row } }) => {
                const { name, to, art, details } = item(row);
                const link = (
                    <ItemTooltip item={row} game={game}>
                        <Link
                            to={to}
                            aria-label={name}
                            className="group inline-flex items-center gap-3"
                        >
                            {art}
                            <span className="min-w-0">
                                <span className="font-medium text-primary group-hover:underline">
                                    {name}
                                </span>
                                <span className="mt-1 block max-w-md break-words text-xs text-muted-foreground">
                                    {details}
                                </span>
                            </span>
                        </Link>
                    </ItemTooltip>
                );
                return watch ? (
                    <span className="inline-flex items-center gap-1">
                        <WatchButton game={game} entry={watch(row)} />
                        {link}
                    </span>
                ) : (
                    link
                );
            },
        }),
        ...fieldColumns,
        // The server orders and filters this column by the ask locked at ingest.
        column.accessor((row) => marketShownAsk(row.prices, chaosRates)?.price.chaos, {
            id: "price",
            header: "Lowest asking price",
            sortDescFirst: true,
            meta: { filter: "range", className: "tabular-nums" },
            cell: ({ row: { original: row } }) => (
                <MarketListingPrices
                    prices={row.prices}
                    game={game}
                    chaosRates={chaosRates}
                    rates={rates}
                />
            ),
        }),
        column.accessor(
            (row) => {
                const change = row.priceTrend[priceWindow(filters.changeWindow).key];
                return change === null ? undefined : 100 * change;
            },
            {
                id: "change",
                header: `Change % · ${filters.changeWindow}`,
                filterFn: "inNumberRange",
                sortDescFirst: true,
                sortUndefined: "last",
                meta: { filter: "range", rangeMin: -100 },
                cell: ({ row }) => (
                    <MarketPriceTrends
                        trend={row.original.priceTrend}
                        currency={filters.currency}
                        selected={filters.changeWindow}
                    />
                ),
            },
        ),
        column.accessor((row) => row.listingCount, {
            id: "listings",
            header: "Listings",
            sortDescFirst: true,
            meta: { filter: "range", className: "tabular-nums" },
            cell: ({ getValue }) => number(getValue()),
        }),
        column.accessor((row) => row.uniqueSellers, {
            id: "sellers",
            header: "Sellers",
            sortDescFirst: true,
            meta: { filter: "range", className: "tabular-nums" },
            cell: ({ getValue }) => number(getValue()),
        }),
        column.accessor((row) => sales(row).period, {
            id: "sales",
            header: "Likely sales",
            sortDescFirst: true,
            meta: { filter: "range", className: "tabular-nums" },
            cell: ({ row: { original: row } }) => {
                const { period, pending, recent } = sales(row);
                return (
                    <>
                        <MarketRecentSales sales={recent} />
                        <p className="mt-1 text-xs text-muted-foreground">
                            {number(period)} in {filters.days} days · {number(pending)} pending
                        </p>
                    </>
                );
            },
        }),
        column.accessor((row) => row.hour, {
            id: "observed",
            header: "Last observed",
            sortDescFirst: true,
            enableColumnFilter: false,
            meta: { className: "whitespace-nowrap text-xs text-muted-foreground" },
            cell: ({ getValue }) => <LocalTime at={getValue() * 1000} />,
        }),
    ]);
}
