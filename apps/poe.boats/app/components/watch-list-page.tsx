import { Pencil, Plus, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router";
import { DataTable } from "~/components/data-table";
import { ItemArt } from "~/components/item-art";
import { LocalTime } from "~/components/local-time";
import {
    changeTone,
    ExchangeDisplayPicker,
    ExchangeItemName,
    ExchangePair,
    exchangeChange,
} from "~/components/market-exchange";
import { MarketExchangeTable } from "~/components/market-exchange-table";
import { MarketDetailFilters } from "~/components/market-form";
import { type MarketListPrices, marketListColumns } from "~/components/market-list-table";
import { Button } from "~/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogTitle,
} from "~/components/ui/dialog";
import { WatchButton, WatchListDialog, WatchListIcon } from "~/components/watch-lists";
import { useWatchLists } from "~/context/watch-lists";
import type { getWatchListMarkets } from "~/db/queries/market.queries";
import { marketItemArtUrl } from "~/lib/item-presentation";
import { marketCompactNumber as compact } from "~/lib/market-number";
import { stashWatchEntry, watchEntryKey, watchListEntries, watchListsFor } from "~/lib/watch-lists";
import { type MarketFilters, marketFiltersSchema, marketLink } from "~/schemas/market";
import {
    WATCH_PRICE_STASH_MAX,
    type WatchEntry,
    type WatchList,
    type WatchListGame,
    type WatchPairRate,
} from "~/schemas/watch-lists";

/** What get_watch_list_prices returns. */
type Prices = Awaited<ReturnType<typeof getWatchListMarkets>>;
type StashRow = Prices["stash"][number];

export type WatchListScope = {
    game: WatchListGame;
    realm: MarketFilters["realm"];
    league: string;
    days: MarketFilters["days"];
    currency: string;
};

/** Prices every entry of the game's lists through get_watch_list_prices. */
function useWatchPrices(scope: WatchListScope, entries: ReturnType<typeof watchListEntries>) {
    const [prices, setPrices] = useState<Prices>();
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);
    const stash = entries.filter((entry) => entry.kind === "stash");
    // The body is the effect's dependency, so prices reload only when it changes.
    const body = JSON.stringify({
        realm: scope.realm,
        league: scope.league,
        days: scope.days,
        currency: scope.currency,
        entries: [
            ...entries.filter((entry) => entry.kind !== "stash"),
            ...stash.slice(0, WATCH_PRICE_STASH_MAX),
        ],
    });
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true);
        setError("");
        fetch("/api/v1/market/watch-list-prices", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            signal: controller.signal,
        })
            .then(async (response) => {
                if (!response.ok) throw new Error("Prices are unavailable. Try again shortly.");
                // The operation parses its result against its output schema before sending it.
                const result: Prices = await response.json();
                setPrices(result);
            })
            .catch((caught: unknown) => {
                if (!controller.signal.aborted)
                    setError(caught instanceof Error ? caught.message : String(caught));
            })
            .finally(() => {
                if (!controller.signal.aborted) setLoading(false);
            });
        return () => controller.abort();
    }, [body]);
    return { prices, error, loading, skipped: stash.length - WATCH_PRICE_STASH_MAX };
}

const PAIR_ART = "size-6 rounded-none border-0 bg-transparent p-0";

function PairTable({
    game,
    rows,
    entries,
}: {
    game: WatchListGame;
    rows: WatchPairRate[];
    entries: Extract<WatchEntry, { kind: "pair" }>[];
}) {
    const change = (value: number | null) =>
        value === null ? (
            <span className="text-muted-foreground">—</span>
        ) : (
            <span className={changeTone(value)}>{exchangeChange(value)}</span>
        );
    return (
        <table className="w-full text-sm">
            <caption className="sr-only">Exchange pairs</caption>
            <thead className="text-left text-xs text-muted-foreground">
                <tr>
                    <th className="w-0 px-4 py-2 font-medium">
                        <span className="sr-only">Watch</span>
                    </th>
                    <th className="py-2 font-medium">Pair</th>
                    <th className="py-2 font-medium">Newest hourly rate</th>
                    <th className="px-2 py-2 text-right font-medium">24h</th>
                    <th className="px-2 py-2 text-right font-medium">7d</th>
                    <th className="py-2 text-right font-medium">Units traded (24h)</th>
                    <th className="px-4 py-2 text-right font-medium">Last traded</th>
                </tr>
            </thead>
            <tbody>
                {entries.map((entry) => {
                    const row = rows.find(
                        (pair) => pair.itemId === entry.itemId && pair.quoteId === entry.quoteId,
                    );
                    return (
                        <tr key={watchEntryKey(entry)} className="border-t border-border">
                            <td className="px-4 py-2">
                                <WatchButton game={game} entry={entry} />
                            </td>
                            <td className="py-2">
                                <ExchangeItemName
                                    itemId={entry.itemId}
                                    name={entry.name}
                                    game={game}
                                    artClassName={PAIR_ART}
                                />
                                <span className="px-1 text-muted-foreground">/</span>
                                <ExchangeItemName
                                    itemId={entry.quoteId}
                                    name={entry.quoteName}
                                    game={game}
                                    artClassName={PAIR_ART}
                                />
                            </td>
                            <td className="py-2 tabular-nums">
                                {row?.rate == null ? (
                                    <span className="text-muted-foreground">
                                        No trades in 7 days
                                    </span>
                                ) : (
                                    <ExchangePair
                                        row={{
                                            itemId: entry.itemId,
                                            name: entry.name,
                                            pair: {
                                                quoteId: entry.quoteId,
                                                name: entry.quoteName,
                                                rate: row.rate,
                                            },
                                        }}
                                        game={game}
                                    />
                                )}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums">
                                {change(row?.change24h ?? null)}
                            </td>
                            <td className="px-2 py-2 text-right tabular-nums">
                                {change(row?.change7d ?? null)}
                            </td>
                            <td className="py-2 text-right tabular-nums">
                                {row ? compact(row.units24h) : "—"}
                            </td>
                            <td className="px-4 py-2 text-right text-xs text-muted-foreground">
                                {row?.hour == null ? "—" : <LocalTime at={row.hour * 1000} />}
                            </td>
                        </tr>
                    );
                })}
            </tbody>
        </table>
    );
}

function StashTable({
    label,
    rows,
    filters,
    prices,
}: {
    label: string;
    rows: StashRow[];
    filters: MarketFilters;
    prices: MarketListPrices;
}) {
    const columns = useMemo(
        () =>
            marketListColumns<StashRow>(filters, "poe1", prices, {
                itemText: (row) => row.name || row.itemKey,
                item: (row) => ({
                    name: row.name || row.itemKey,
                    to: marketLink(filters, row),
                    art: (
                        <ItemArt
                            src={marketItemArtUrl(row.iconAsset, "poe1")}
                            name={row.name || row.baseType}
                            className="size-12"
                            decorative
                        />
                    ),
                    details: [
                        row.baseType,
                        row.identified ? "Identified" : "Unidentified",
                        row.corrupted ? "Corrupted" : "",
                        row.signatureValue,
                    ]
                        .filter(Boolean)
                        .join(" · "),
                }),
                sales: (row) => ({
                    period: row.periodSales,
                    pending: row.periodPending,
                    recent: row.recentSales,
                }),
                watch: stashWatchEntry,
            }),
        [filters, prices],
    );
    return (
        <DataTable
            label={label}
            data={rows}
            columns={columns}
            getRowId={(row) => watchEntryKey(stashWatchEntry(row))}
        />
    );
}

function WatchListSection({
    list,
    scope,
    prices,
    exchangeLink,
    onEdit,
    onDelete,
}: {
    list: WatchList;
    scope: WatchListScope;
    prices: Prices | undefined;
    exchangeLink: (itemId: string) => string;
    onEdit: () => void;
    onDelete: () => void;
}) {
    const exchange = list.entries.filter((entry) => entry.kind === "exchange");
    const pairs = list.entries.filter((entry) => entry.kind === "pair");
    const stash = list.entries.filter((entry) => entry.kind === "stash");
    const exchangeRows = exchange.flatMap(
        (entry) => prices?.exchange.find((row) => row.itemId === entry.itemId) ?? [],
    );
    const stashKeys = new Set(stash.map((entry) => watchEntryKey(entry)));
    const stashRows =
        prices?.stash.filter((row) => stashKeys.has(watchEntryKey(stashWatchEntry(row)))) ?? [];
    const pricedStash = new Set(stashRows.map((row) => watchEntryKey(stashWatchEntry(row))));
    const missing = prices
        ? [
              ...exchange.filter(
                  (entry) => !exchangeRows.some((row) => row.itemId === entry.itemId),
              ),
              ...stash.filter((entry) => !pricedStash.has(watchEntryKey(entry))),
          ]
        : [];
    const filters = useMemo(
        () =>
            marketFiltersSchema.parse({
                realm: scope.realm,
                league: prices?.league ?? scope.league,
                days: scope.days,
                currency: scope.currency,
            }),
        [scope, prices?.league],
    );
    const listPrices = useMemo(
        () => ({ chaosRates: prices?.chaosRates ?? {}, rates: prices?.priceRates ?? {} }),
        [prices],
    );
    return (
        <section
            aria-label={list.name}
            className="overflow-hidden rounded-xl border border-border bg-card"
        >
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-3">
                <h3 className="flex items-center gap-2 text-sm font-semibold">
                    <WatchListIcon list={list} className="size-7" />
                    {list.name}
                    <span className="text-xs font-normal text-muted-foreground">
                        {list.entries.length} {list.entries.length === 1 ? "entry" : "entries"}
                    </span>
                </h3>
                <div className="flex gap-1">
                    <Button variant="ghost" size="xs" onClick={onEdit}>
                        <Pencil /> Edit
                    </Button>
                    {list.favorite ? null : (
                        <Button variant="ghost" size="xs" onClick={onDelete}>
                            <Trash2 /> Delete
                        </Button>
                    )}
                </div>
            </header>
            {list.entries.length === 0 ? (
                <p className="px-4 py-6 text-sm text-muted-foreground">
                    {list.favorite
                        ? "Star an exchange item, pair or market item to add it here."
                        : "Add exchange items, pairs or market items with their list button."}
                </p>
            ) : !prices ? (
                <p className="px-4 py-6 text-sm text-muted-foreground" role="status">
                    Loading prices…
                </p>
            ) : (
                <div className="divide-y divide-border">
                    {exchangeRows.length ? (
                        <MarketExchangeTable
                            label={`${list.name} exchange items`}
                            rows={exchangeRows}
                            game={scope.game}
                            unit={scope.game === "poe2" ? "exalted" : "chaos"}
                            rates={prices.priceRates}
                            itemLink={exchangeLink}
                        />
                    ) : null}
                    {pairs.length ? (
                        <PairTable game={scope.game} rows={prices.pairs} entries={pairs} />
                    ) : null}
                    {stashRows.length ? (
                        <StashTable
                            label={`${list.name} market items`}
                            rows={stashRows}
                            filters={filters}
                            prices={listPrices}
                        />
                    ) : null}
                    {missing.length ? (
                        <div className="px-4 py-3 text-xs text-muted-foreground">
                            No data in {prices.league || "this season"} for:{" "}
                            {missing.map((entry, index) => (
                                <span
                                    key={watchEntryKey(entry)}
                                    className="inline-flex items-center"
                                >
                                    {index ? ", " : null}
                                    {entry.name}
                                    <WatchButton game={scope.game} entry={entry} />
                                </span>
                            ))}
                        </div>
                    ) : null}
                </div>
            )}
        </section>
    );
}

/** The game's watch lists, Favorites first, each priced in the selected season. */
export function WatchListPage({
    scope,
    exchangeLink,
}: {
    scope: WatchListScope;
    exchangeLink: (league: string, itemId: string) => string;
}) {
    const { mode, lists, delete: deleteList } = useWatchLists();
    const [editing, setEditing] = useState<WatchList | "new">();
    const [deleting, setDeleting] = useState<WatchList>();
    const gameLists = watchListsFor(lists, scope.game);
    const entries = useMemo(() => watchListEntries(lists, scope.game), [lists, scope.game]);
    const { prices, error, loading, skipped } = useWatchPrices(scope, entries);
    const league = prices?.league ?? scope.league;
    const itemLink = useCallback(
        (itemId: string) => exchangeLink(league, itemId),
        [exchangeLink, league],
    );
    let note: ReactNode = null;
    if (mode === "local")
        note = (
            <>
                Saved in this browser.{" "}
                <Link to="/login" className="text-primary underline">
                    Sign in
                </Link>{" "}
                to keep lists on your account.
            </>
        );
    else if (mode === "account") note = "Saved to your account.";
    return (
        <>
            <MarketDetailFilters
                league={league}
                seasons={prices?.seasons ?? []}
                days={scope.days}
                game={scope.game}
                {...(scope.game === "poe1" ? { realm: scope.realm, currency: scope.currency } : {})}
            />
            <section aria-label="My lists" className="space-y-4">
                <header className="flex flex-wrap items-end justify-between gap-2">
                    <div>
                        <h2 className="text-xl font-semibold">My lists</h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {league || "Season"} · {note}
                        </p>
                    </div>
                    <div className="grid justify-items-end gap-2">
                        <Button
                            size="sm"
                            disabled={mode === "loading"}
                            onClick={() => setEditing("new")}
                        >
                            <Plus /> New list
                        </Button>
                        <ExchangeDisplayPicker game={scope.game} />
                    </div>
                </header>
                {error ? (
                    <p role="alert" className="text-sm text-destructive">
                        {error}
                    </p>
                ) : null}
                {loading && prices ? (
                    <p role="status" className="text-xs text-muted-foreground">
                        Updating prices…
                    </p>
                ) : null}
                {skipped > 0 ? (
                    <p className="text-xs text-muted-foreground">
                        {skipped} market items past the first {WATCH_PRICE_STASH_MAX} are not
                        priced.
                    </p>
                ) : null}
                {mode === "loading" ? (
                    <p role="status" className="text-sm text-muted-foreground">
                        Loading your lists…
                    </p>
                ) : (
                    gameLists.map((list) => (
                        <WatchListSection
                            key={list.id}
                            list={list}
                            scope={scope}
                            prices={prices}
                            exchangeLink={itemLink}
                            onEdit={() => setEditing(list)}
                            onDelete={() => setDeleting(list)}
                        />
                    ))
                )}
            </section>
            <WatchListDialog
                open={editing !== undefined}
                onOpenChange={(open) => {
                    if (!open) setEditing(undefined);
                }}
                game={scope.game}
                list={editing === "new" ? undefined : editing}
            />
            <Dialog
                open={deleting !== undefined}
                onOpenChange={(open) => {
                    if (!open) setDeleting(undefined);
                }}
            >
                <DialogContent>
                    <DialogTitle>Delete {deleting?.name}?</DialogTitle>
                    <DialogDescription>
                        This removes the list and its {deleting?.entries.length ?? 0} entries. The
                        markets themselves are not affected. This cannot be undone.
                    </DialogDescription>
                    <DialogFooter>
                        <Button variant="outline" onClick={() => setDeleting(undefined)}>
                            Cancel
                        </Button>
                        <Button
                            variant="destructive"
                            onClick={async () => {
                                if (deleting && (await deleteList(deleting.id)))
                                    setDeleting(undefined);
                            }}
                        >
                            Delete list
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </>
    );
}
