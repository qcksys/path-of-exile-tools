import {
    parseTempleRoom,
    parseTempleRoomMarket,
    TEMPLE_APEX_LEVELS,
    TEMPLE_CHRONICLE,
    TEMPLE_SOUL_CORE_BAND_LABELS,
    type TempleApexLevel,
} from "@poe-tools/market";
import { type ReactNode, useMemo, useState } from "react";
import { Link } from "react-router";
import { DataTable, dataTableColumns } from "~/components/data-table";
import { ItemTooltip } from "~/components/item-tooltip";
import { MarketListingPrice } from "~/components/market-listing-price";
import { withTempleRoomDetails } from "~/components/temple-room-details";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import type { getMarketData } from "~/db/queries/market.queries";
import { forbiddenJewelGroup } from "~/lib/forbidden-jewels";
import { marketShownAsk } from "~/lib/market-listing-prices";
import { marketNumber as number } from "~/lib/market-number";
import type { MarketPriceRates } from "~/lib/market-price-currencies";
import { templeMarketFields } from "~/lib/temple-rooms";
import { type MarketFilters, marketLink } from "~/schemas/market";

export type VariantRow = Awaited<ReturnType<typeof getMarketData>>["variants"][number];

/** The variant table's best sellers, shown until "Show all" is pressed. */
const SHOWN_TABLE_VARIANTS = 10;

/** Uniques split by linked sockets as poe.ninja does: 5L, 6L and everything under 5 links. */
export function linksLabel(links: number) {
    return links ? `${links}L` : "0–4L";
}

/** `linkSplit`: the variant's market also lists its link counts, so a merged variant says so. */
export function variantLabel(variant: VariantRow, linkSplit: boolean) {
    const parts = [
        variant.signatureValue,
        // A map's signature already says it is unidentified.
        variant.identified || variant.signatureKind === "map" ? "" : "Unidentified",
        variant.corrupted ? "Corrupted" : "",
        variant.links !== null ? linksLabel(variant.links) : linkSplit ? "Any links" : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : "Standard";
}

/**
 * The variant table's group: a crafting base's first band, a Forbidden jewel's class and
 * ascendancy, else its state. Chronicle of Atzoatl markets list in `TempleVariantTable`.
 */
function variantGroup(variant: VariantRow) {
    // A crafting base's first band: its item level, or a Cluster Jewel's skill.
    if (variant.signatureKind === "base") return variant.signatureValue.split(" · ")[0]!;
    return (
        forbiddenJewelGroup(variant) ??
        [variant.identified ? "Identified" : "Unidentified", variant.corrupted ? "Corrupted" : ""]
            .filter(Boolean)
            .join(" · ")
    );
}

export type Prices = { chaosRates: Record<string, number>; rates: MarketPriceRates };

export function VariantPrice({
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

export const variantColumn = dataTableColumns<VariantRow>();

export type VariantLinks = {
    game: "poe1" | "poe2";
    label: (variant: VariantRow) => string;
    link: (variant: VariantRow) => string;
    isCurrent: (variant: VariantRow) => boolean;
    expanded: boolean;
    setExpanded: (expanded: boolean) => void;
};

export function VariantLink({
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
export function VariantTable({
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

/** Many variants list as a searchable table, with their class and ascendancy or state. */
export function GroupedVariantTable({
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

/**
 * A Chronicle of Atzoatl market: a temple's crafting rooms, or an open room or Apex. Lists with any
 * of these use `TempleVariantTable`.
 */
export const isTempleVariant = (variant: VariantRow) =>
    variant.signatureKind === "temple" || variant.signatureKind === "temple-room";

const templeFields = (variant: VariantRow) =>
    templeMarketFields(variant.signatureKind, variant.signatureValue);

const none = <span className="text-muted-foreground">—</span>;

/**
 * Chronicle of Atzoatl markets with the Apex's area level, the room and the band of Soul Core
 * chance in columns of their own, which the search reads and each filter narrows.
 */
export function TempleVariantTable({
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
                variantColumn.accessor(links.label, {
                    id: "variant",
                    header: "Market",
                    meta: { filter: "text" },
                    cell: ({ getValue, row: { original: variant } }) => (
                        <VariantLink variant={variant} links={links}>
                            {getValue()}
                        </VariantLink>
                    ),
                }),
                variantColumn.accessor((variant) => templeFields(variant).apex, {
                    id: "apex",
                    header: "Apex",
                    sortUndefined: "last",
                    meta: { filter: "text", className: "whitespace-nowrap" },
                    cell: ({ getValue }) => getValue() ?? none,
                }),
                variantColumn.accessor((variant) => templeFields(variant).room, {
                    id: "room",
                    header: "Room",
                    sortUndefined: "last",
                    meta: { filter: "text" },
                    cell: ({ getValue }) => getValue() ?? none,
                }),
                // Filters and sorts by the band's lower bound, so 300 to 500 keeps 300–399% and up.
                variantColumn.accessor(
                    (variant) => {
                        const band = templeFields(variant).soulCores;
                        return band === undefined ? undefined : Number.parseInt(band, 10);
                    },
                    {
                        id: "soulCores",
                        header: "Soul Core chance",
                        sortUndefined: "last",
                        meta: { filter: "range", className: "whitespace-nowrap" },
                        cell: ({ row: { original: variant } }) =>
                            templeFields(variant).soulCores ?? none,
                    },
                ),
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

/** A Chronicle of Atzoatl's tier 3 rooms with and without the Apex, then the Apex's Soul Core bands. */
export function TempleMatrices(props: TempleTableProps) {
    if (!props.variants.some((variant) => variant.signatureKind === "temple-room")) return null;
    return (
        <>
            <p className="text-sm text-muted-foreground">
                Each open room price is for the whole temple. A temple with several open rooms
                contributes to each matching row.
            </p>
            <TempleRoomMatrix {...props} />
            <TempleSoulCoreMatrix {...props} />
        </>
    );
}

/**
 * The Temples category: every Chronicle of Atzoatl market as the Chronicle's page lists them, each
 * linking to its own page.
 */
export function MarketTemples({
    variants,
    filters,
    prices,
    game,
}: {
    variants: VariantRow[];
    filters: MarketFilters;
    prices: Prices;
    game: "poe1" | "poe2";
}) {
    const [expanded, setExpanded] = useState(false);
    const links = useMemo(
        (): VariantLinks => ({
            game,
            label: (variant) => variantLabel(variant, false),
            link: (variant) => marketLink(filters, variant),
            isCurrent: () => false,
            expanded,
            setExpanded,
        }),
        [game, filters, expanded],
    );
    return (
        <section
            aria-label="Temple markets"
            className="space-y-2 rounded-xl border border-border bg-card p-4"
        >
            <TempleMatrices variants={variants} links={links} prices={prices} game={game} />
            <TempleVariantTable variants={variants} links={links} prices={prices} game={game} />
        </section>
    );
}
