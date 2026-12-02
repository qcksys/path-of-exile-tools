import {
    MAP_ATLAS_DROPS_BANDS,
    MAP_ATLAS_DROPS_LABELS,
    MAP_CONTENT_LABELS,
    MAP_CONTENTS,
    MAP_DELIRIUM_BANDS,
    MAP_DELIRIUM_LABELS,
    MAP_INFLUENCE_LABELS,
    MAP_INFLUENCES,
    MAP_MOD_BANDS,
    MAP_MOD_LABELS,
    mapValueMeets,
    mapVariantConditions,
    parseMapVariantValue,
    parseMarketClusterValue,
    parseTempleRoom,
    parseTempleRoomMarket,
    TEMPLE_APEX_LEVELS,
    TEMPLE_CHRONICLE,
    TEMPLE_SOUL_CORE_BAND_LABELS,
    type TempleApexLevel,
} from "@poe-tools/market";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, type ShouldRevalidateFunctionArgs, useSearchParams } from "react-router";
import { CurrencyLabel } from "~/components/currency-label";
import { DataTable, dataTableColumns } from "~/components/data-table";
import { ItemArt } from "~/components/item-art";
import { ItemTooltip } from "~/components/item-tooltip";
import { LocalTime, useTimeZone } from "~/components/local-time";
import { MarketAxisToggles } from "~/components/market-axis-filters";
import { MarketPriceTrends } from "~/components/market-exchange";
import { FlagToggle, MarketDetailFilters } from "~/components/market-form";
import { MarketHistory, MarketHistoryPrice } from "~/components/market-history";
import { MarketListingPrice } from "~/components/market-listing-price";
import { MarketModValues } from "~/components/market-mod-values";
import { RouteError } from "~/components/route-error";
import { withTempleRoomDetails } from "~/components/temple-room-details";
import { Button } from "~/components/ui/button";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { WatchButton } from "~/components/watch-lists";
import { dbContext } from "~/context";
import { getMarketData } from "~/db/queries/market.queries";
import { usePendingSearchParams } from "~/hooks/use-pending-search-params";
import { forbiddenJewelGroup } from "~/lib/forbidden-jewels";
import { marketItemArtUrl } from "~/lib/item-presentation";
import { formatTime } from "~/lib/local-time";
import { MARKET_BASE_NOTE } from "~/lib/market-bases";
import { MARKET_MAP_AXES } from "~/lib/market-kinds";
import { marketShownAsk } from "~/lib/market-listing-prices";
import { marketNumber as number } from "~/lib/market-number";
import type { MarketPriceRates } from "~/lib/market-price-currencies";
import { stashWatchEntry } from "~/lib/watch-lists";
import {
    MARKET_ITEM_VIEW_PARAMS,
    type MarketFilters,
    marketFiltersSchema,
    marketItemViewFilters,
    marketLink,
    parseMarketFilters,
} from "~/schemas/market";
import type { Route } from "./+types/item";

export const meta: Route.MetaFunction = ({ params }) => [
    { title: `${params.item} · Season market · POE.BOATS` },
];

export function loader({ request, context, params }: Route.LoaderArgs) {
    return getMarketData(
        context.get(dbContext),
        parseMarketFilters(request, { item: params.item }),
        "history",
    );
}

/** The variant table's filters narrow rows already loaded, so they skip the loader. */
export function shouldRevalidate({
    currentUrl,
    nextUrl,
    defaultShouldRevalidate,
}: ShouldRevalidateFunctionArgs) {
    const withoutView = (url: URL) => {
        const params = new URLSearchParams(url.search);
        for (const param of MARKET_ITEM_VIEW_PARAMS) params.delete(param);
        return `${url.pathname}?${params}`;
    };
    return withoutView(currentUrl) === withoutView(nextUrl) ? false : defaultShouldRevalidate;
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
    return <RouteError error={error} />;
}

type HistoryRow = Awaited<ReturnType<typeof getMarketData>>["history"][number];
type VariantRow = Awaited<ReturnType<typeof getMarketData>>["variants"][number];

/** Up to this many variants show as links; more list as a searchable, grouped table. */
const SHOWN_VARIANTS = 20;
/** The variant table's best sellers, shown until "Show all" is pressed. */
const SHOWN_TABLE_VARIANTS = 10;

/** Uniques split by linked sockets as poe.ninja does: 5L, 6L and everything under 5 links. */
function linksLabel(links: number) {
    return links ? `${links}L` : "0–4L";
}

/** `linkSplit`: the variant's market also lists its link counts, so a merged variant says so. */
function variantLabel(variant: VariantRow, linkSplit: boolean) {
    const parts = [
        variant.signatureValue,
        // A map's signature already says it is unidentified.
        variant.identified || variant.signatureKind === "map" ? "" : "Unidentified",
        variant.corrupted ? "Corrupted" : "",
        variant.links !== null ? linksLabel(variant.links) : linkSplit ? "Any links" : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : "Standard";
}

/** The variant table's group: a Forbidden jewel's class and ascendancy, else its state. */
function variantGroup(variant: VariantRow) {
    if (variant.signatureKind === "temple-room") {
        const market = parseTempleRoomMarket(variant.signatureValue);
        if (market.soulCoreBand) return "Apex by Soul Core chance";
        return market.rooms.length > 1 ? "Apex and tier 3 room" : "Open room";
    }
    if (variant.signatureKind === "temple") return "Crafting room combination";
    // A crafting base's first band: its item level, or a Cluster Jewel's skill.
    if (variant.signatureKind === "base") return variant.signatureValue.split(" · ")[0]!;
    return (
        forbiddenJewelGroup(variant) ??
        [variant.identified ? "Identified" : "Unidentified", variant.corrupted ? "Corrupted" : ""]
            .filter(Boolean)
            .join(" · ")
    );
}

type Prices = { chaosRates: Record<string, number>; rates: MarketPriceRates };

function VariantPrice({
    variant,
    prices,
    game,
}: {
    variant: VariantRow;
    prices: Prices;
    game: "poe1" | "poe2";
}) {
    const shown = marketShownAsk(variant.prices, prices.chaosRates);
    return shown ? (
        <MarketListingPrice price={shown.price} rates={prices.rates} game={game} />
    ) : null;
}

const variantColumn = dataTableColumns<VariantRow>();

type VariantLinks = {
    game: "poe1" | "poe2";
    label: (variant: VariantRow) => string;
    link: (variant: VariantRow) => string;
    isCurrent: (variant: VariantRow) => boolean;
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
};

function VariantLink({
    variant,
    links: { game, label, link, isCurrent, setExpanded },
    children,
}: {
    variant: VariantRow;
    links: VariantLinks;
    children: ReactNode;
}) {
    return (
        <ItemTooltip game={game} item={withTempleRoomDetails(variant)}>
            <Link
                to={link(variant)}
                onClick={(event) => {
                    if (
                        !(event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) &&
                        event.button === 0
                    )
                        setExpanded(false);
                }}
                aria-label={label(variant)}
                aria-current={isCurrent(variant) ? "page" : undefined}
                className={`text-primary hover:underline ${isCurrent(variant) ? "font-semibold" : ""}`}
            >
                {children}
            </Link>
        </ItemTooltip>
    );
}

/** Variants arrive best selling first, which is what "top" means until a column is sorted. */
function VariantTable({
    variants,
    identity,
    links,
    prices,
    game,
    search = false,
    className = "text-sm",
}: {
    variants: VariantRow[];
    identity: ReturnType<typeof variantColumn.columns>;
    links: VariantLinks;
    prices: Prices;
    game: "poe1" | "poe2";
    search?: boolean;
    className?: string;
}) {
    const columns = useMemo(() => {
        const count = { sortDescFirst: true, meta: { filter: "range" } } as const;
        return [
            ...identity,
            ...variantColumn.columns([
                variantColumn.accessor(
                    (variant) => marketShownAsk(variant.prices, prices.chaosRates)?.price.chaos,
                    {
                        id: "price",
                        header: "Lowest ask",
                        ...count,
                        sortUndefined: "last",
                        cell: ({ row: { original: variant } }) => (
                            <VariantPrice variant={variant} prices={prices} game={game} />
                        ),
                    },
                ),
                variantColumn.accessor("listingCount", {
                    header: "Listings",
                    ...count,
                    cell: ({ getValue }) => number(getValue()),
                }),
                variantColumn.accessor("periodSales", {
                    header: "Likely sales",
                    ...count,
                    cell: ({ getValue }) => number(getValue()),
                }),
            ]),
        ];
    }, [identity, prices, game]);
    return (
        <DataTable
            label="Item variants"
            data={variants}
            columns={columns}
            getRowId={links.link}
            search={search}
            limit={{
                maxRows: SHOWN_TABLE_VARIANTS,
                expanded: links.expanded,
                setExpanded: links.setExpanded,
            }}
            keepRow={links.isCurrent}
            className={className}
        />
    );
}

function ClusterVariantTable({
    variants,
    links,
    prices,
    game,
}: {
    variants: VariantRow[];
    links: VariantLinks;
    prices: Prices;
    game: "poe1" | "poe2";
}) {
    const identity = useMemo(
        () =>
            variantColumn.columns([
                variantColumn.accessor(
                    (row) => parseMarketClusterValue(row.signatureValue)!.group,
                    {
                        id: "group",
                        header: "Group",
                        meta: { filter: "text", className: "w-full min-w-48 whitespace-normal" },
                        cell: ({ getValue, row }) => (
                            <VariantLink variant={row.original} links={links}>
                                {getValue()}
                            </VariantLink>
                        ),
                    },
                ),
                variantColumn.accessor(
                    (row) => parseMarketClusterValue(row.signatureValue)!.passives,
                    {
                        id: "passives",
                        header: "Passives",
                        meta: { filter: "range" },
                    },
                ),
                variantColumn.accessor((row) => parseMarketClusterValue(row.signatureValue)!.ilvl, {
                    id: "ilvl",
                    header: "ilvl range",
                    meta: { filter: "text", className: "whitespace-nowrap" },
                }),
            ]),
        [links],
    );
    return (
        <VariantTable
            variants={variants}
            identity={identity}
            links={links}
            prices={prices}
            game={game}
            search
            className="text-sm [&_td]:px-2 [&_th]:px-2 [&_th:not(:first-child)_input]:w-16"
        />
    );
}

/** Many variants list as a searchable table, with their class and ascendancy or state. */
function GroupedVariantTable({
    variants,
    links,
    prices,
    game,
}: {
    variants: VariantRow[];
    links: VariantLinks;
    prices: Prices;
    game: "poe1" | "poe2";
}) {
    const identity = useMemo(
        () =>
            variantColumn.columns([
                variantColumn.accessor(variantGroup, {
                    id: "group",
                    header: "Group",
                    meta: { filter: "text", className: "whitespace-nowrap text-muted-foreground" },
                }),
                variantColumn.accessor(links.label, {
                    id: "variant",
                    header: "Variant",
                    meta: { filter: "text" },
                    cell: ({ getValue, row: { original: variant } }) => (
                        <VariantLink variant={variant} links={links}>
                            {getValue()}
                        </VariantLink>
                    ),
                }),
            ]),
        [links],
    );
    return (
        <VariantTable
            variants={variants}
            identity={identity}
            links={links}
            prices={prices}
            game={game}
            search
        />
    );
}

/** The matrix's price columns: the room's own market, then with an open Apex at each area level. */
const TEMPLE_MATRIX_COLUMNS = [undefined, ...TEMPLE_APEX_LEVELS] as const;

type TempleTableProps = {
    variants: VariantRow[];
    links: VariantLinks;
    prices: Prices;
    game: "poe1" | "poe2";
};

/** One temple market's price and listing count, or a dash when it has none. */
function TempleMarketCell({
    variant,
    links,
    prices,
    game,
}: Omit<TempleTableProps, "variants"> & { variant: VariantRow | undefined }) {
    return (
        <TableCell>
            {variant ? (
                <>
                    <VariantLink variant={variant} links={links}>
                        {variant.prices ? (
                            <VariantPrice variant={variant} prices={prices} game={game} />
                        ) : (
                            "Unpriced"
                        )}
                    </VariantLink>
                    <span className="block text-xs text-muted-foreground">
                        {number(variant.listingCount)} listings
                    </span>
                </>
            ) : (
                "—"
            )}
        </TableCell>
    );
}

/** Open-Apex markets by the band of Soul Core chance the temple's open rooms add. */
function TempleSoulCoreMatrix({ variants, links, prices, game }: TempleTableProps) {
    const cells = useMemo(() => {
        const byBand = new Map<string, VariantRow>();
        for (const variant of variants) {
            if (variant.signatureKind !== "temple-room") continue;
            const { apexLevel, soulCoreBand } = parseTempleRoomMarket(variant.signatureValue);
            if (!apexLevel || !soulCoreBand) continue;
            const key = `${apexLevel} ${soulCoreBand}`;
            if (!byBand.has(key)) byBand.set(key, variant);
        }
        return byBand;
    }, [variants]);
    if (!cells.size) return null;
    return (
        <Table aria-label="Apex prices by Soul Core chance" className="text-sm">
            <TableHeader>
                <TableRow>
                    <TableHead>Increased Soul Core chance</TableHead>
                    {TEMPLE_APEX_LEVELS.map((level) => (
                        <TableHead key={level}>Apex, area level {level}</TableHead>
                    ))}
                </TableRow>
            </TableHeader>
            <TableBody>
                {TEMPLE_SOUL_CORE_BAND_LABELS.map((band) => (
                    <TableRow key={band}>
                        <TableHead scope="row">{band}</TableHead>
                        {TEMPLE_APEX_LEVELS.map((level) => (
                            <TempleMarketCell
                                key={level}
                                variant={cells.get(`${level} ${band}`)}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                        ))}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

/** Tier 3 rooms' open-room markets, alone and with an open Apex at each area level. */
function TempleRoomMatrix({ variants, links, prices, game }: TempleTableProps) {
    const rows = useMemo(() => {
        const byRoom = new Map<string, Map<TempleApexLevel | undefined, VariantRow>>();
        for (const variant of variants) {
            if (variant.signatureKind !== "temple-room") continue;
            const { apexLevel, rooms } = parseTempleRoomMarket(variant.signatureValue);
            const room = rooms.at(-1)!;
            if (parseTempleRoom(room).tier !== 3) continue;
            const cells = byRoom.get(room) ?? new Map();
            if (!cells.has(apexLevel)) cells.set(apexLevel, variant);
            byRoom.set(room, cells);
        }
        return [...byRoom];
    }, [variants]);
    if (!rows.length) return null;
    return (
        <Table aria-label="Tier 3 room prices with the Apex" className="text-sm">
            <TableHeader>
                <TableRow>
                    <TableHead>Tier 3 room</TableHead>
                    <TableHead>Room open</TableHead>
                    {TEMPLE_APEX_LEVELS.map((level) => (
                        <TableHead key={level}>With Apex, area level {level}</TableHead>
                    ))}
                </TableRow>
            </TableHeader>
            <TableBody>
                {rows.map(([room, cells]) => (
                    <TableRow key={room}>
                        <TableHead scope="row">
                            <ItemTooltip
                                game={game}
                                item={withTempleRoomDetails({
                                    name: null,
                                    itemKey: TEMPLE_CHRONICLE,
                                    signatureKind: "temple-room",
                                    signatureValue: room,
                                })}
                            >
                                <span>{parseTempleRoom(room).name}</span>
                            </ItemTooltip>
                        </TableHead>
                        {TEMPLE_MATRIX_COLUMNS.map((level) => (
                            <TempleMarketCell
                                key={level ?? "room"}
                                variant={cells.get(level)}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                        ))}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

type MapFields = NonNullable<ReturnType<typeof parseMapVariantValue>>;

const mapFields = (variant: VariantRow) => parseMapVariantValue(variant.signatureValue);

/** A column holding a band's position, so it sorts in band order rather than by its label. */
function mapBandColumn<Band extends string>(
    header: string,
    bands: readonly Band[],
    labels: readonly string[],
    band: (fields: MapFields) => Band | undefined,
) {
    return variantColumn.accessor(
        (variant) => {
            const fields = mapFields(variant);
            const value = fields && band(fields);
            return value ? bands.indexOf(value) : undefined;
        },
        {
            id: header,
            header,
            enableColumnFilter: false,
            sortDescFirst: false,
            sortUndefined: "last",
            meta: { className: "whitespace-nowrap" },
            cell: ({ getValue }) => {
                const index = getValue();
                return index === undefined ? "—" : labels[index];
            },
        },
    );
}

/** A column naming the parts a map can show several of, e.g. `Memory + Citadel`. */
function mapListColumn(header: string, names: (fields: MapFields) => readonly string[]) {
    return variantColumn.accessor(
        (variant) => {
            const fields = mapFields(variant);
            return (fields && names(fields).join(" + ")) || undefined;
        },
        {
            id: header,
            header,
            enableColumnFilter: false,
            sortDescFirst: false,
            sortUndefined: "last",
            cell: ({ getValue }) => getValue() ?? "—",
        },
    );
}

/** Whether the variant table's filters, the same ones the map list has, allow a variant. */
function mapVariantMatcher(filters: MarketFilters) {
    const conditions = mapVariantConditions(filters);
    const { identification, corruption = "all" } = filters;
    return (variant: VariantRow) =>
        (!conditions || mapValueMeets(variant.signatureValue, conditions)) &&
        (identification === "all" || String(variant.identified) === identification) &&
        (corruption === "all" || String(variant.corrupted) === corruption);
}

/** A map's variants, one column per part of their signature, narrowed by toggles. */
function MapVariantTable({
    variants,
    filters,
    onFilter,
    links,
    prices,
    game,
}: {
    variants: VariantRow[];
    filters: MarketFilters;
    onFilter: (name: string, value: string) => void;
    links: VariantLinks;
    prices: Prices;
    game: "poe1" | "poe2";
}) {
    const identity = useMemo(
        () =>
            variantColumn.columns([
                variantColumn.accessor(
                    (variant) => {
                        const mods = mapFields(variant)?.mods;
                        return mods ? MAP_MOD_BANDS.indexOf(mods) : MAP_MOD_BANDS.length;
                    },
                    {
                        id: "Mods",
                        header: "Mods",
                        enableColumnFilter: false,
                        sortDescFirst: false,
                        meta: { className: "whitespace-nowrap" },
                        cell: ({ getValue, row: { original: variant } }) => (
                            <VariantLink variant={variant} links={links}>
                                {MAP_MOD_LABELS[getValue()] ?? "Unidentified"}
                            </VariantLink>
                        ),
                    },
                ),
                mapBandColumn(
                    "Atlas Drops",
                    MAP_ATLAS_DROPS_BANDS,
                    MAP_ATLAS_DROPS_LABELS,
                    ({ atlasDrops }) => atlasDrops,
                ),
                mapBandColumn(
                    "Delirium",
                    MAP_DELIRIUM_BANDS,
                    MAP_DELIRIUM_LABELS,
                    ({ delirium }) => delirium,
                ),
                mapListColumn("Content", ({ contents }) =>
                    contents.map((content) => MAP_CONTENT_LABELS[MAP_CONTENTS.indexOf(content)]!),
                ),
                mapListColumn("Influence", ({ influences }) =>
                    influences.map(
                        (influence) => MAP_INFLUENCE_LABELS[MAP_INFLUENCES.indexOf(influence)]!,
                    ),
                ),
                variantColumn.accessor((variant) => Number(variant.corrupted), {
                    id: "Corrupted",
                    header: "Corrupted",
                    enableColumnFilter: false,
                    sortDescFirst: true,
                    cell: ({ getValue }) => (getValue() ? "Corrupted" : "—"),
                }),
            ]),
        [links],
    );
    const shown = useMemo(() => {
        const fields = variants.flatMap((variant) => mapFields(variant) ?? []);
        return {
            mapMods: new Set(fields.flatMap(({ mods }) => mods ?? [])),
            mapAtlasDrops: new Set(fields.flatMap(({ atlasDrops }) => atlasDrops ?? [])),
            mapDelirium: new Set(fields.map(({ delirium }) => delirium)),
            mapContent: new Set(
                fields.flatMap(({ contents }) => (contents.length ? contents : ["none"])),
            ),
            mapInfluence: new Set(
                fields.flatMap(({ influences }) => (influences.length ? influences : ["none"])),
            ),
        };
    }, [variants]);
    const rows = useMemo(() => variants.filter(mapVariantMatcher(filters)), [variants, filters]);
    return (
        <>
            <MarketAxisToggles
                filters={filters}
                axes={MARKET_MAP_AXES}
                shown={shown}
                onChange={onFilter}
            >
                <FlagToggle
                    name="identification"
                    legend="Identification"
                    label="Identified"
                    value={filters.identification}
                    onChange={(value) => onFilter("identification", value)}
                />
                <FlagToggle
                    name="corruption"
                    legend="Corruption"
                    label="Corrupted"
                    value={filters.corruption ?? "all"}
                    onChange={(value) => onFilter("corruption", value)}
                />
            </MarketAxisToggles>
            {rows.length < variants.length ? (
                <p role="status" className="text-xs text-muted-foreground">
                    {rows.length} of {variants.length} variants match these filters
                </p>
            ) : null}
            <VariantTable
                variants={rows}
                identity={identity}
                links={links}
                prices={prices}
                game={game}
            />
        </>
    );
}

function sameMarket(a: VariantRow, b: VariantRow) {
    return (
        a.itemKey === b.itemKey &&
        a.identified === b.identified &&
        a.corrupted === b.corrupted &&
        a.signatureKind === b.signatureKind &&
        a.signatureValue === b.signatureValue
    );
}

const column = dataTableColumns<HistoryRow>();

function HourlyTable({ rows, game }: { rows: HistoryRow[]; game: "poe1" | "poe2" }) {
    const timeZone = useTimeZone();
    const columns = useMemo(() => {
        const price = (value: number | undefined, row: HistoryRow) => (
            <MarketHistoryPrice value={value} rates={row.priceRates} game={game} />
        );
        const count = { sortDescFirst: true, meta: { filter: "range" } } as const;
        return column.columns([
            // Filtered by the shown text; before hydration the epoch seconds keep the same order.
            column.accessor(
                (row) => (timeZone ? formatTime(row.hour * 1000, timeZone) : String(row.hour)),
                {
                    id: "hour",
                    header: "Hour",
                    sortDescFirst: true,
                    meta: { filter: "text", className: "whitespace-nowrap" },
                    cell: ({ row }) => <LocalTime at={row.original.hour * 1000} />,
                },
            ),
            column.accessor((row) => row.merged?.median, {
                id: "ask",
                header: "Median ask",
                ...count,
                sortUndefined: "last",
                cell: ({ getValue, row }) => price(getValue(), row.original),
            }),
            column.accessor("listingCount", {
                header: "Listings observed",
                ...count,
                cell: ({ getValue }) => number(getValue()),
            }),
            column.accessor("likelySales", {
                header: "Likely sales",
                ...count,
                cell: ({ getValue }) => number(getValue()),
            }),
            column.accessor((row) => row.mergedSales?.median, {
                id: "salesAsk",
                header: "Median last ask of likely sales",
                ...count,
                sortUndefined: "last",
                cell: ({ getValue, row }) => price(getValue(), row.original),
            }),
            column.accessor("pendingCount", {
                header: "Pending",
                ...count,
                cell: ({ getValue }) => number(getValue()),
            }),
        ]);
    }, [game, timeZone]);
    return (
        <DataTable
            label="Hourly observations"
            data={rows}
            columns={columns}
            getRowId={(row) => String(row.hour)}
            search
            className="mt-3"
        />
    );
}

export default function MarketItem({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
    const {
        seasons,
        history,
        variants,
        modValues,
        chaosRates,
        priceRates,
        baseDescription,
        priceTrend,
    } = loaderData;
    const [searchParams, setSearchParams] = useSearchParams();
    const pending = usePendingSearchParams();
    const viewParams = pending ?? searchParams;
    const filters = useMemo(
        () => ({ ...loaderData.filters, ...marketItemViewFilters(viewParams) }),
        [loaderData.filters, viewParams],
    );
    // setSearchParams reads the rendered params, which would lose a toggle made before the last
    // one's navigation lands.
    const latestParams = useRef(viewParams);
    useEffect(() => {
        latestParams.current = viewParams;
    }, [viewParams]);
    const setViewFilter = useCallback(
        (name: string, value: string) => {
            const next = new URLSearchParams(latestParams.current);
            next.delete("page");
            if (value && value !== "all") next.set(name, value);
            else next.delete(name);
            latestParams.current = next;
            setSearchParams(next, { replace: true, preventScrollReset: true });
        },
        [setSearchParams],
    );
    const selected = history.at(-1);
    const game = filters.realm === "poe2" ? "poe2" : "poe1";
    const prices = useMemo(() => ({ chaosRates, rates: priceRates }), [chaosRates, priceRates]);
    const selection = useMemo(() => {
        const parsed =
            pending &&
            marketFiltersSchema.safeParse({ ...Object.fromEntries(pending), item: filters.item });
        return parsed?.success ? parsed.data : filters;
    }, [pending, filters]);
    const isCurrent = useCallback(
        (variant: VariantRow) =>
            variant.itemKey === selection.item &&
            String(variant.identified) === selection.identified &&
            String(variant.corrupted) === selection.corrupted &&
            variant.signatureKind === selection.kind &&
            variant.signatureValue === selection.value &&
            (variant.links === null ? undefined : String(variant.links)) === selection.links,
        [selection],
    );
    const label = useCallback(
        (variant: VariantRow) =>
            variantLabel(
                variant,
                variants.some((other) => other.links !== null && sameMarket(other, variant)),
            ),
        [variants],
    );
    const link = useCallback((variant: VariantRow) => marketLink(filters, variant), [filters]);
    const [expanded, setExpanded] = useState(false);
    const links = useMemo(
        (): VariantLinks => ({ game, label, link, isCurrent, expanded, setExpanded }),
        [game, label, link, isCurrent, expanded],
    );
    const variantLink = (variant: VariantRow) => (
        <li key={link(variant)}>
            <ItemTooltip game={game} item={withTempleRoomDetails(variant)}>
                <Link
                    to={link(variant)}
                    aria-current={isCurrent(variant) ? "page" : undefined}
                    className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 ${isCurrent(variant) ? "border-primary bg-primary/10 text-primary" : "border-border hover:bg-muted"}`}
                >
                    {label(variant)}
                    <span className="text-xs text-muted-foreground">
                        {variant.prices ? (
                            <>
                                <VariantPrice variant={variant} prices={prices} game={game} />
                                {" · "}
                            </>
                        ) : null}
                        {number(variant.periodSales)} sales
                    </span>
                </Link>
            </ItemTooltip>
        </li>
    );
    const selectedLinks = filters.links === undefined ? null : Number(filters.links);
    const otherVariants = variants.some((variant) => !isCurrent(variant));
    const itemName =
        variants.find((variant) => variant.itemKey === filters.item)?.name || filters.item;
    const periodSales = history.reduce((sum, row) => sum + row.likelySales, 0);
    return (
        <>
            <MarketDetailFilters
                league={filters.league}
                days={filters.days}
                seasons={seasons}
                realm={filters.realm}
                currency={filters.currency}
                game={game}
            />
            {!selected ? (
                <Link to={marketLink(filters)} className="text-sm text-primary">
                    ← Back to markets
                </Link>
            ) : null}
            {otherVariants ? (
                <nav
                    aria-label="Item variants"
                    className="space-y-2 rounded-xl border border-border bg-card p-4"
                >
                    <h2 className="text-sm font-semibold">
                        Variants of {itemName}{" "}
                        <span className="font-normal text-muted-foreground">
                            ({variants.length})
                        </span>
                    </h2>
                    {variants.some((variant) => variant.signatureKind === "temple-room") && (
                        <>
                            <p className="text-sm text-muted-foreground">
                                Each open room price is for the whole temple. A temple with several
                                open rooms contributes to each matching row.
                            </p>
                            <TempleRoomMatrix
                                variants={variants}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                            <TempleSoulCoreMatrix
                                variants={variants}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                        </>
                    )}
                    {variants.every(
                        (variant) =>
                            variant.signatureKind === "base" &&
                            parseMarketClusterValue(variant.signatureValue),
                    ) ? (
                        <ClusterVariantTable
                            variants={variants}
                            links={links}
                            prices={prices}
                            game={game}
                        />
                    ) : variants.length > SHOWN_VARIANTS ? (
                        variants.every(mapFields) ? (
                            <MapVariantTable
                                variants={variants}
                                filters={filters}
                                onFilter={setViewFilter}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                        ) : (
                            <GroupedVariantTable
                                variants={variants}
                                links={links}
                                prices={prices}
                                game={game}
                            />
                        )
                    ) : (
                        <ul className="flex flex-wrap gap-2 text-sm">
                            {variants.map(variantLink)}
                        </ul>
                    )}
                </nav>
            ) : null}
            {selected ? (
                <section
                    className="space-y-4 rounded-xl border border-border bg-card p-5"
                    aria-label="Item price history"
                >
                    <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                            <Link
                                to={marketLink(filters)}
                                className="text-sm text-muted-foreground underline"
                            >
                                ← Back to markets
                            </Link>
                            <h2 className="mt-2 text-2xl font-semibold">
                                <ItemTooltip
                                    openOnClick
                                    item={withTempleRoomDetails(selected)}
                                    game={game}
                                >
                                    <Button
                                        variant="ghost"
                                        className="h-auto gap-3 p-0 text-2xl font-semibold"
                                    >
                                        <ItemArt
                                            src={marketItemArtUrl(selected.iconAsset, game)}
                                            name={selected.name || selected.baseType}
                                            className="size-16"
                                            decorative
                                        />
                                        {selected.name || selected.itemKey}
                                    </Button>
                                </ItemTooltip>
                                <WatchButton
                                    game={game}
                                    entry={stashWatchEntry(selected)}
                                    className="ml-2 align-middle"
                                />
                            </h2>
                            <p className="text-sm text-muted-foreground">
                                {/* A map's signature already says it is unidentified. */}
                                {[
                                    selected.signatureKind === "base"
                                        ? ""
                                        : selected.identified
                                          ? "Identified"
                                          : selected.signatureKind === "map"
                                            ? ""
                                            : "Unidentified",
                                    selected.corrupted ? "Corrupted" : "",
                                    selected.signatureValue,
                                    selectedLinks !== null ? linksLabel(selectedLinks) : "",
                                    baseDescription,
                                ]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </p>
                            {selected.signatureKind === "base" ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                    {MARKET_BASE_NOTE}
                                </p>
                            ) : null}
                        </div>
                        <div className="flex flex-wrap items-start gap-6">
                            {priceTrend ? (
                                <section aria-label="Price change" className="space-y-1">
                                    <p className="text-xs text-muted-foreground">
                                        Lowest asking price in{" "}
                                        <CurrencyLabel currency={filters.currency} game={game} />
                                    </p>
                                    <MarketPriceTrends trend={priceTrend} />
                                </section>
                            ) : null}
                            <div className="text-right">
                                <p className="text-3xl font-semibold tabular-nums">
                                    {number(periodSales)}
                                </p>
                                <p className="text-sm text-muted-foreground">
                                    likely sales in period
                                </p>
                            </div>
                        </div>
                    </div>
                    <MarketHistory
                        points={history}
                        game={game}
                        summary="Hourly observations and inferred sale prices (latest 72 hours with data)"
                    >
                        <HourlyTable rows={history.slice(-72).reverse()} game={game} />
                    </MarketHistory>
                </section>
            ) : filters.item ? (
                <p role="status">No observations for this variant in the selected period.</p>
            ) : null}
            {modValues?.length ? (
                <MarketModValues filters={filters} values={modValues} game={game} />
            ) : null}
        </>
    );
}
