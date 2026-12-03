import { useEffect, useMemo, useState } from "react";
import { Form, Link, useSearchParams } from "react-router";
import { toast } from "sonner";
import { bossMoney as money } from "~/components/boss-money";
import { BossRotaAlerts } from "~/components/boss-rota-alerts";
import {
    BossKillTime,
    BossRotaOverview,
    BossRotaTracker,
    useBossPace,
} from "~/components/boss-rota-tracker";
import { CurrencyLabel } from "~/components/currency-label";
import { DataTable, dataTableColumns } from "~/components/data-table";
import { CatalogItemArt, ItemArt } from "~/components/item-art";
import { ItemText, ItemTooltip } from "~/components/item-tooltip";
import { RouteError } from "~/components/route-error";
import { Button } from "~/components/ui/button";
import { FormSelect, FormSelectItem } from "~/components/ui/form-select";
import { Input } from "~/components/ui/input";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { dbContext, envContext } from "~/context";
import {
    BOSS_ENCOUNTERS,
    type BossId,
    bossInvitation,
    INVITATION_QUANTITY_FIELDS,
} from "~/data/boss-encounters";
import { formatDropChances, parseDropChances } from "~/lib/boss-drop-chances";
import { formatItemPrices, parseItemPrices } from "~/lib/boss-item-prices";
import { PROFIT_TRIALS } from "~/lib/boss-profit-chances";
import { netPerHour } from "~/lib/boss-rota-log";
import { marketItemArtUrl } from "~/lib/item-presentation";
import { marketNumber } from "~/lib/market-number";
import { fractionScale, type RotaValueScale, rotaValueScale } from "~/lib/rota-value-scale";
import { parseVapidJwk, vapidPublicKey } from "~/lib/web-push.server";
import type { SiteHandle } from "~/routes/layouts/site";
import {
    type BossOrder,
    type BossRotaResult,
    bossRotaInputSchema,
    invitationQuantitySchema,
    PROFIT_RUNS,
} from "~/schemas/boss-rota";
import { loadBossRota } from "~/services/boss-rota.server";
import type { Route } from "./+types/boss-rota";

export const handle = { section: "PoE 1" } satisfies SiteHandle;
export function meta() {
    return [{ title: "Boss Rota Profits · POE.BOATS" }];
}
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
    return <RouteError error={error} />;
}
export async function loader({ request, context, params }: Route.LoaderArgs) {
    const input = bossRotaInputSchema.safeParse({
        ...Object.fromEntries(new URL(request.url).searchParams),
        boss: params.boss,
    });
    if (!input.success)
        throw new Response(null, { status: 400, statusText: "Invalid boss rota settings" });
    const vapidJwk = parseVapidJwk(context.get(envContext).VAPID_PRIVATE_JWK);
    return {
        ...input.data,
        result: await loadBossRota(context.get(dbContext), input.data),
        pushPublicKey: vapidJwk && vapidPublicKey(vapidJwk),
    };
}

type Encounter = BossRotaResult["encounters"][number];
type RotaItem = Encounter["entries"][number] & { ledgerQuantityPerKill?: number };
const itemColumn = dataTableColumns<RotaItem>();

function BossArt({ boss }: { boss: Encounter }) {
    if (boss.icon)
        return (
            <img src={boss.icon} alt="" width={32} height={32} className="size-8 object-contain" />
        );
    const entry = boss.entries[0];
    if (!entry) return null;
    return entry.market?.iconAsset ? (
        <ItemArt
            src={marketItemArtUrl(entry.market.iconAsset)}
            name={entry.name}
            className="size-8"
            decorative
        />
    ) : (
        <CatalogItemArt
            id={entry.market?.itemId}
            name={entry.market?.artName ?? entry.name}
            game="poe1"
        />
    );
}

function itemScales(items: RotaItem[]) {
    return {
        unit: rotaValueScale(items.map((item) => item.quote?.unitChaos)),
        value: rotaValueScale(items.map((item) => item.valueChaos)),
        quantity: rotaValueScale(items.map((item) => item.quantityPerKill)),
        volume: rotaValueScale(items.map((item) => item.quote?.units24h)),
        listings: rotaValueScale(items.map((item) => item.quote?.listings)),
        sales: rotaValueScale(items.map((item) => item.quote?.likelySales24h)),
    };
}

function QuoteActivity({
    quote,
    scales,
}: {
    quote: RotaItem["quote"];
    scales: ReturnType<typeof itemScales>;
}) {
    if (!quote) return <span className="text-muted-foreground">Unpriced</span>;
    if (quote.source === "custom")
        return (
            <div className="mt-1 grid gap-0.5 whitespace-normal text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Your price</span>
                <span>
                    {quote.marketUnitChaos === undefined
                        ? "No market price"
                        : `Market ${marketNumber(quote.marketUnitChaos)}c`}
                </span>
            </div>
        );
    const observed = new Date((quote.hour ?? 0) * 1000).toISOString();
    return (
        <div className="mt-1 grid gap-0.5 whitespace-normal text-xs text-muted-foreground">
            {quote.foulbornState && (
                <span>
                    {quote.foulbornState === "unidentified"
                        ? "Unidentified Foulborn"
                        : "Lowest identified Foulborn variant in quote hour"}
                </span>
            )}
            {quote.invitationState && (
                <span>
                    {quote.invitationState === "corrupted"
                        ? "Corrupted invitation fallback"
                        : "Uncorrupted invitation"}
                </span>
            )}
            {quote.source === "exchange" ? (
                <span style={scales.volume(quote.units24h)}>
                    {quote.units24h === undefined
                        ? "Volume unavailable"
                        : `${marketNumber(quote.units24h / 24)} units/h · ${marketNumber(quote.units24h)} traded / 24h`}
                </span>
            ) : (
                <>
                    <span style={scales.listings(quote.listings)}>
                        {quote.listings === undefined
                            ? "Listing count unavailable"
                            : `${marketNumber(quote.listings)} listed in quote hour`}
                    </span>
                    <span
                        style={scales.sales(quote.likelySales24h)}
                        className={
                            quote.likelySales24h === 0 ? "font-medium text-foreground" : undefined
                        }
                    >
                        {quote.likelySales24h === undefined
                            ? "Sales unavailable"
                            : `${marketNumber(quote.likelySales24h)} likely sales / 24h`}
                    </span>
                </>
            )}
            <time dateTime={observed}>
                {quote.source === "exchange" ? "Exchange" : "Merchant ask"} ·{" "}
                {observed.slice(0, 16).replace("T", " ")} UTC
            </time>
        </div>
    );
}

function ItemTable({
    entries,
    items,
    title,
    divine,
    poolValue,
    pricedLoot,
    scales,
    poolScale,
    chanceForm,
    priceForm,
}: {
    /** The id of the form whose submission applies edited chances; set to make chances editable. */
    chanceForm?: string;
    /** The id of the form whose submission applies your prices; set to make unit prices editable. */
    priceForm?: string;
    entries?: boolean;
    items: RotaItem[];
    title: string;
    divine: number | null;
    poolValue?: Encounter["poolValues"][number];
    pricedLoot?: number | null;
    scales: ReturnType<typeof itemScales>;
    poolScale?: RotaValueScale;
}) {
    const columns = useMemo(
        () =>
            itemColumn.columns([
                itemColumn.accessor("name", {
                    header: "Item",
                    meta: { filter: "text" },
                    cell: ({ row: { original: item } }) =>
                        item.market ? (
                            <ItemTooltip
                                game="poe1"
                                item={{
                                    name: item.market.artName || item.name,
                                    itemId: item.market.itemId,
                                    signatureKind: item.quote?.foulbornState
                                        ? "foulborn"
                                        : undefined,
                                    identified: item.quote?.foulbornState !== "unidentified",
                                    corrupted: item.quote?.invitationState === "corrupted",
                                }}
                            >
                                <Link
                                    to={item.market.href}
                                    className="inline-flex items-center gap-2 font-medium text-primary hover:underline"
                                >
                                    {item.market.iconAsset ? (
                                        <ItemArt
                                            src={marketItemArtUrl(item.market.iconAsset)}
                                            name={item.name}
                                            className="size-7"
                                            decorative
                                        />
                                    ) : (
                                        <CatalogItemArt
                                            id={item.market.itemId}
                                            name={item.market.artName}
                                        />
                                    )}
                                    <span className="whitespace-normal">{item.name}</span>
                                </Link>
                            </ItemTooltip>
                        ) : (
                            <ItemText name={item.name} game="poe1" />
                        ),
                }),
                itemColumn.accessor("quantityPerKill", {
                    enableColumnFilter: false,
                    header: entries ? "Per kill" : "Chance",
                    sortDescFirst: true,
                    cell: ({ getValue, row: { original: item } }) => {
                        const ledger = item.ledgerQuantityPerKill;
                        return (
                            <div className="grid gap-0.5">
                                {chanceForm && ledger !== undefined ? (
                                    <Input
                                        form={chanceForm}
                                        name={`chance:${item.name}`}
                                        aria-label={`${item.name} chance per kill (%)`}
                                        className="h-7 w-28"
                                        type="number"
                                        min={0}
                                        max={100}
                                        step="any"
                                        defaultValue={chancePercent(getValue())}
                                    />
                                ) : (
                                    <span
                                        style={(entries ? scales.quantity : fractionScale)(
                                            getValue(),
                                        )}
                                    >
                                        {entries
                                            ? getValue()
                                            : `${marketNumber(getValue() * 100)}%`}
                                    </span>
                                )}
                                {ledger !== undefined && !sameAmount(ledger, getValue()) && (
                                    <small className="text-muted-foreground">
                                        Edited · Ledger {marketNumber(ledger * 100)}%
                                    </small>
                                )}
                            </div>
                        );
                    },
                }),
                itemColumn.accessor((item) => item.quote?.unitChaos, {
                    id: "unit",
                    enableColumnFilter: false,
                    header: "Unit price",
                    sortDescFirst: true,
                    sortUndefined: "last",
                    cell: ({ row: { original: item } }) => (
                        <>
                            {priceForm ? (
                                <Input
                                    form={priceForm}
                                    name={`price:${item.name}`}
                                    aria-label={`${item.name} unit price (chaos)`}
                                    className="h-7 w-28"
                                    type="number"
                                    min={0}
                                    step="any"
                                    placeholder="No price"
                                    defaultValue={item.quote?.unitChaos ?? ""}
                                />
                            ) : (
                                item.quote && money(divine, item.quote.unitChaos, null, scales.unit)
                            )}
                            <QuoteActivity quote={item.quote} scales={scales} />
                        </>
                    ),
                }),
                itemColumn.accessor((item) => item.valueChaos ?? undefined, {
                    id: "value",
                    enableColumnFilter: false,
                    header: "Value per kill",
                    sortDescFirst: true,
                    sortUndefined: "last",
                    cell: ({ row: { original: item } }) => (
                        <>
                            {money(divine, item.valueChaos, null, scales.value)}
                            {!!pricedLoot && item.valueChaos !== null && (
                                <small
                                    className="block text-muted-foreground"
                                    style={fractionScale(item.valueChaos / pricedLoot)}
                                >
                                    {marketNumber((100 * item.valueChaos) / pricedLoot)}% of priced
                                    loot
                                </small>
                            )}
                        </>
                    ),
                }),
            ]),
        [entries, divine, pricedLoot, scales, chanceForm, priceForm],
    );
    return (
        <section className="min-w-0">
            <h3 className="mb-1 font-heading text-lg font-semibold">{title}</h3>
            {poolValue && (
                <p className="mb-2 text-sm text-muted-foreground">
                    {money(
                        divine,
                        poolValue.fullyPriced ? poolValue.pricedChaosPerKill : null,
                        poolValue.pricedChaosPerKill,
                        poolScale,
                    )}{" "}
                    per kill
                    {poolValue.shareOfPricedLoot !== null && (
                        <>
                            {" "}
                            ·{" "}
                            <span style={fractionScale(poolValue.shareOfPricedLoot)}>
                                {marketNumber(100 * poolValue.shareOfPricedLoot)}% of priced loot
                            </span>
                        </>
                    )}
                </p>
            )}
            <DataTable label={title} data={items} columns={columns} getRowId={(row) => row.name} />
        </section>
    );
}

const quantityFields = Object.values(INVITATION_QUANTITY_FIELDS);
const CHANCE_FORM = "drop-chances";
const PRICE_FORM = "item-prices";

function chancePercent(chance: number) {
    return Number((chance * 100).toPrecision(8));
}
/** A chance or price read back from an input, rounded to eight significant figures, matches. */
function sameAmount(a: number, b: number) {
    return Math.abs(a - b) <= 1e-6 * Math.max(a, b);
}

export default function BossRotaPage({ loaderData }: Pick<Route.ComponentProps, "loaderData">) {
    const { boss, result, q, pricing, order, direction, pushPublicKey } = loaderData;
    const invitation = bossInvitation(boss);
    const [params, setParams] = useSearchParams();
    const [editingChances, setEditingChances] = useState(false);
    const [editingPrices, setEditingPrices] = useState(false);
    useEffect(() => {
        const next = new URLSearchParams(params);
        try {
            for (const field of quantityFields) {
                if (next.has(field)) continue;
                const saved = localStorage.getItem(`boss-rota:${field}`);
                if (saved === null) continue;
                const parsed = invitationQuantitySchema.safeParse(saved);
                if (parsed.success && parsed.data !== undefined)
                    next.set(field, String(parsed.data));
            }
            for (const [field, valid] of [
                ["chances", (text: string) => !parseDropChances(text).issues.length],
                ["prices", (text: string) => !parseItemPrices(text).issues.length],
            ] as const) {
                const saved = next.has(field) ? null : localStorage.getItem(`boss-rota:${field}`);
                if (saved && valid(saved)) next.set(field, saved);
            }
        } catch {
            return;
        }
        if (next.size !== params.size) setParams(next, { replace: true, preventScrollReset: true });
    }, [params, setParams]);
    const edited = useMemo(
        () => parseDropChances(loaderData.chances).chances,
        [loaderData.chances],
    );
    const chances = formatDropChances(edited);
    const ownPrices = useMemo(() => parseItemPrices(loaderData.prices).prices, [loaderData.prices]);
    const prices = formatItemPrices(ownPrices);
    const quantityParams = quantityFields.flatMap((field) =>
        loaderData[field] === undefined ? [] : [[field, String(loaderData[field])] as const],
    );
    const carriedParams = [
        ...quantityParams,
        ...(chances ? [["chances", chances] as const] : []),
        ...(prices ? [["prices", prices] as const] : []),
    ];
    /** Shares an edit in the URL and remembers it in this browser; refuses an invalid one. */
    function saveEdits(field: "chances" | "prices", text: string, issue: string | undefined) {
        if (issue) {
            toast.error(issue);
            return false;
        }
        const next = new URLSearchParams(params);
        if (text) next.set(field, text);
        else next.delete(field);
        try {
            if (text) localStorage.setItem(`boss-rota:${field}`, text);
            else localStorage.removeItem(`boss-rota:${field}`);
        } catch {
            // The URL retains the edits when browser storage is unavailable.
        }
        setParams(next, { preventScrollReset: true });
        return true;
    }
    function saveChances(id: string | null, edits: Record<string, number> | null) {
        const { [id ?? ""]: _, ...others } = id === null ? {} : edited;
        const text = formatDropChances(
            id !== null && edits && Object.keys(edits).length ? { ...others, [id]: edits } : others,
        );
        return saveEdits("chances", text, parseDropChances(text).issues[0]);
    }
    function savePrices(next: Record<string, number>) {
        const text = formatItemPrices(next);
        return saveEdits("prices", text, parseItemPrices(text).issues[0]);
    }
    const editedBosses = Object.keys(edited).flatMap((id) =>
        Object.hasOwn(BOSS_ENCOUNTERS, id) ? [BOSS_ENCOUNTERS[id as BossId].name] : [],
    );
    const { leagues, league, runs, encounters, chaosPerDivine: divine } = result;
    const [pace, savePace] = useBossPace(league, result.priorLeagues);
    const selected = boss === "all" ? undefined : encounters[0];
    const details = useMemo(
        () =>
            selected && {
                entries: itemScales(selected.entries),
                drops: itemScales(selected.drops),
                pool: rotaValueScale(selected.poolValues.map((row) => row.pricedChaosPerKill)),
            },
        [selected],
    );
    const costScale = rotaValueScale(encounters.map((b) => b.total.entryChaos));
    const lootScale = rotaValueScale(encounters.map((b) => b.total.pricedLootChaos));
    const netScale = rotaValueScale(
        encounters.map((b) => b.perKill.profitFromPricedDropsChaos),
        0,
    );
    const totalScale = rotaValueScale(
        encounters.map((b) => b.total.profitFromPricedDropsChaos),
        0,
    );
    const horizonScale = rotaValueScale(
        encounters.flatMap((b) => b.profitChances.map((h) => h.pricedAverageNetChaos)),
        0,
    );
    const hourlyScale = rotaValueScale(
        encounters.map((b) => netPerHour(b.perKill.profitFromPricedDropsChaos, pace[b.id] ?? null)),
        0,
    );
    const link = (id: string, sort = order, dir = direction) => {
        const path = id === "all" ? "/1/boss-rota" : `/1/boss-rota/${id}`;
        return `${path}?${new URLSearchParams({ league, runs: String(runs), ...(q && { q }), pricing, order: sort, direction: dir, ...Object.fromEntries(carriedParams) })}`;
    };
    function heading(label: string, key: BossOrder) {
        const active = order === key;
        const next = active
            ? direction === "asc"
                ? "desc"
                : "asc"
            : key === "name"
              ? "asc"
              : "desc";
        return (
            <TableHead
                key={key}
                scope="col"
                aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : undefined}
            >
                {boss === "all" ? (
                    <Link
                        to={link("all", key, next)}
                        className="inline-flex items-center gap-1 hover:underline"
                        aria-label={`Sort by ${label}`}
                    >
                        {label}
                        <span aria-hidden="true">
                            {active ? (direction === "asc" ? "↑" : "↓") : "↕"}
                        </span>
                    </Link>
                ) : (
                    label
                )}
            </TableHead>
        );
    }
    const kills = runs === 1 ? "1 kill" : `${marketNumber(runs)} kills`;
    return (
        <main className="mx-auto flex w-full min-w-0 max-w-[104rem] flex-1 flex-col gap-6 px-4 py-8">
            <header className="space-y-2">
                <h1 className="flex items-center gap-2 font-heading text-3xl font-bold">
                    {selected && <BossArt boss={selected} />}
                    {selected ? `${selected.name} rota` : "Boss rota profits"}
                </h1>
                <p className="text-muted-foreground">
                    One player pays for each entry set and keeps all drops from that instance.
                </p>
            </header>
            <Form
                key={`${league}-${runs}-${boss}-${q}-${pricing}-${invitation && loaderData[invitation.field]}`}
                method="get"
                onSubmit={(event) => {
                    if (!invitation) return;
                    const value = new FormData(event.currentTarget).get(invitation.field);
                    const key = `boss-rota:${invitation.field}`;
                    try {
                        if (value === "" || Number(value) === invitation.defaultQuantity)
                            localStorage.removeItem(key);
                        else if (typeof value === "string") localStorage.setItem(key, value);
                    } catch {
                        // The URL retains the quantity when browser storage is unavailable.
                    }
                }}
                className="flex flex-wrap items-end gap-3"
            >
                <Input type="hidden" name="order" value={order} />
                <Input type="hidden" name="direction" value={direction} />
                {carriedParams.map(
                    ([field, value]) =>
                        field !== invitation?.field && (
                            <Input key={field} type="hidden" name={field} value={value} />
                        ),
                )}
                {boss === "all" ? (
                    <label htmlFor="boss-pricing" className="grid gap-1 text-sm">
                        Price coverage
                        <FormSelect id="boss-pricing" name="pricing" defaultValue={pricing}>
                            <FormSelectItem value="all">All bosses</FormSelectItem>
                            <FormSelectItem value="complete">Fully priced</FormSelectItem>
                            <FormSelectItem value="partial">Priced drops only</FormSelectItem>
                            <FormSelectItem value="unknown">Unknown profit</FormSelectItem>
                        </FormSelect>
                    </label>
                ) : (
                    <Input type="hidden" name="pricing" value={pricing} />
                )}
                {boss === "all" ? (
                    <label htmlFor="boss-filter" className="grid gap-1 text-sm">
                        Filter bosses
                        <Input
                            id="boss-filter"
                            type="search"
                            name="q"
                            defaultValue={q}
                            placeholder="Boss name"
                            maxLength={100}
                        />
                    </label>
                ) : (
                    <Input type="hidden" name="q" value={q} />
                )}
                <label htmlFor="boss-league" className="grid gap-1 text-sm">
                    PC league
                    <FormSelect
                        id="boss-league"
                        name="league"
                        defaultValue={leagues.includes(league) ? league : leagues[0]}
                        disabled={!leagues.length}
                    >
                        {leagues.map((name) => (
                            <FormSelectItem key={name} value={name}>
                                {name}
                            </FormSelectItem>
                        ))}
                    </FormSelect>
                </label>
                <label htmlFor="boss-kills" className="grid w-28 gap-1 text-sm">
                    Kills
                    <Input
                        id="boss-kills"
                        name="runs"
                        type="number"
                        required
                        min={1}
                        max={10000}
                        defaultValue={runs}
                    />
                </label>
                {invitation && (
                    <label htmlFor="invitation-quantity" className="grid gap-1 text-sm">
                        Invitation quantity (%)
                        <Input
                            id="invitation-quantity"
                            name={invitation.field}
                            className="w-32"
                            type="number"
                            min={0}
                            step="any"
                            defaultValue={loaderData[invitation.field] ?? ""}
                            placeholder={`Default ${invitation.defaultQuantity}`}
                        />
                    </label>
                )}
                <Button type="submit" disabled={!leagues.length}>
                    Calculate
                </Button>
                {boss !== "all" && (
                    <Link to={link("all")} className="text-sm text-primary underline">
                        All bosses
                    </Link>
                )}
            </Form>
            {editedBosses.length > 0 && (
                <p className="text-sm" role="status">
                    Edited drop chances apply to {editedBosses.join(", ")}.{" "}
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto p-0"
                        onClick={() => saveChances(null, null)}
                    >
                        Reset all to Perandus Ledger chances
                    </Button>
                </p>
            )}
            {Object.keys(ownPrices).length > 0 && (
                <p className="text-sm" role="status">
                    Your prices replace market quotes for {Object.keys(ownPrices).sort().join(", ")}
                    .{" "}
                    <Button
                        type="button"
                        variant="link"
                        className="h-auto p-0"
                        onClick={() => savePrices({})}
                    >
                        Reset all to market prices
                    </Button>
                </p>
            )}
            {pushPublicKey && leagues.includes(league) && (
                <BossRotaAlerts
                    league={league}
                    pace={pace}
                    quantities={Object.fromEntries(
                        quantityParams.map(([field, value]) => [field, Number(value)]),
                    )}
                    publicKey={pushPublicKey}
                />
            )}
            {encounters.length ? (
                <>
                    <section>
                        <h2 className="mb-2 font-heading text-xl font-semibold">
                            Expected return for {kills}
                        </h2>
                        <p className="mb-3 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
                            Low{" "}
                            <span
                                aria-hidden="true"
                                className="h-1.5 w-16 rounded-full bg-linear-to-r from-chart-5 via-foreground to-chart-3"
                            />{" "}
                            High
                            <span>
                                Each metric has its own range. Percentages use 0–100%. Net returns
                                and differences centre on zero.
                            </span>
                        </p>
                        <Table className="tabular-nums">
                            <TableHeader>
                                <TableRow>
                                    <TableHead
                                        colSpan={5 + Number(runs > 1) + Number(boss === "all")}
                                        scope="colgroup"
                                    >
                                        Expected value
                                    </TableHead>
                                    <TableHead colSpan={PROFIT_RUNS.length} scope="colgroup">
                                        Chance to profit · average net return
                                    </TableHead>
                                </TableRow>
                                <TableRow>
                                    {heading("Boss", "name")}
                                    {boss === "all" && (
                                        <TableHead scope="col">Seconds per kill</TableHead>
                                    )}
                                    {heading("Entry cost", "cost")}
                                    {heading("Loot value", "loot")}
                                    {heading("Net per kill", "profit")}
                                    {runs > 1 && heading(`Net for ${kills}`, "total")}
                                    {heading("Drops priced", "coverage")}
                                    {PROFIT_RUNS.map((n) =>
                                        heading(`${n} ${n === 1 ? "run" : "runs"}`, `chance${n}`),
                                    )}
                                </TableRow>
                            </TableHeader>
                            <TableBody>
                                {encounters.map((encounter) => {
                                    const { id, name, drops, perKill, total, profitChances } =
                                        encounter;
                                    const pricedCount = drops.filter((row) => row.quote).length;
                                    return (
                                        <TableRow key={`${league}:${id}`}>
                                            <TableCell>
                                                {selected ? (
                                                    name
                                                ) : (
                                                    <Link
                                                        to={link(id)}
                                                        className="inline-flex items-center gap-2 font-medium text-primary underline"
                                                    >
                                                        <BossArt boss={encounter} />
                                                        {name}
                                                    </Link>
                                                )}
                                            </TableCell>
                                            {boss === "all" && (
                                                <TableCell>
                                                    <BossKillTime
                                                        label={`Seconds per kill for ${name}`}
                                                        seconds={pace[id] ?? null}
                                                        setSeconds={(seconds) =>
                                                            savePace(id, seconds)
                                                        }
                                                    />
                                                </TableCell>
                                            )}
                                            <TableCell>
                                                {money(divine, total.entryChaos, null, costScale)}
                                            </TableCell>
                                            <TableCell>
                                                {money(
                                                    divine,
                                                    total.lootChaos,
                                                    total.pricedLootChaos,
                                                    lootScale,
                                                )}
                                            </TableCell>
                                            <TableCell>
                                                {money(
                                                    divine,
                                                    perKill.profitChaos,
                                                    perKill.profitFromPricedDropsChaos,
                                                    netScale,
                                                )}
                                                {pace[id] && (
                                                    <small className="block text-muted-foreground">
                                                        {money(
                                                            divine,
                                                            netPerHour(
                                                                perKill.profitChaos,
                                                                pace[id],
                                                            ),
                                                            netPerHour(
                                                                perKill.profitFromPricedDropsChaos,
                                                                pace[id],
                                                            ),
                                                            hourlyScale,
                                                        )}
                                                        /hour
                                                    </small>
                                                )}
                                            </TableCell>
                                            {runs > 1 && (
                                                <TableCell className="font-medium">
                                                    {money(
                                                        divine,
                                                        total.profitChaos,
                                                        total.profitFromPricedDropsChaos,
                                                        totalScale,
                                                    )}
                                                </TableCell>
                                            )}
                                            <TableCell
                                                style={fractionScale(pricedCount / drops.length)}
                                            >
                                                {pricedCount} / {drops.length}
                                            </TableCell>
                                            {profitChances.map(
                                                ({
                                                    runs: horizon,
                                                    chance,
                                                    averageNetChaos,
                                                    pricedAverageNetChaos,
                                                }) => (
                                                    <TableCell key={horizon}>
                                                        <span style={fractionScale(chance)}>
                                                            {chance === null
                                                                ? "Unknown"
                                                                : `${total.lootChaos === null ? "≥ " : ""}${marketNumber(100 * chance)}%`}
                                                        </span>
                                                        <small
                                                            className="block text-muted-foreground"
                                                            title={`Average net for ${horizon} runs`}
                                                        >
                                                            {money(
                                                                divine,
                                                                averageNetChaos,
                                                                pricedAverageNetChaos,
                                                                horizonScale,
                                                            )}
                                                        </small>
                                                    </TableCell>
                                                ),
                                            )}
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </Table>
                        <p className="mt-3 text-sm text-muted-foreground">
                            ≥ counts only priced drops. A missing entry price leaves net profit
                            unknown. Chance to profit means total loot exceeds the full entry cost.
                            One-run odds use the drop distribution. Longer rotas use{" "}
                            {marketNumber(PROFIT_TRIALS)} simulated rotas each. Average net is the
                            expected total after entry costs for that many runs.
                            {divine !== null && (
                                <>
                                    {" "}
                                    1{" "}
                                    <CurrencyLabel
                                        currency="divine"
                                        label="Divine Orb"
                                        game="poe1"
                                        iconOnly
                                    />{" "}
                                    = {marketNumber(divine)}{" "}
                                    <CurrencyLabel
                                        currency="chaos"
                                        label="Chaos Orbs"
                                        game="poe1"
                                        iconOnly
                                    />
                                    .
                                </>
                            )}
                        </p>
                    </section>
                    {boss === "all" && <BossRotaOverview league={league} link={link} />}
                    {selected && details && (
                        <>
                            <BossRotaTracker
                                key={league + selected.id}
                                boss={selected}
                                league={league}
                                divine={divine}
                                seconds={pace[selected.id] ?? null}
                                setSeconds={(seconds) => savePace(selected.id, seconds)}
                            />
                            <form
                                id={PRICE_FORM}
                                aria-label="Your prices"
                                className="flex flex-wrap items-center gap-3 text-sm"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    const data = new FormData(event.currentTarget);
                                    const next = { ...ownPrices };
                                    for (const item of [...selected.entries, ...selected.drops]) {
                                        const raw = data.get(`price:${item.name}`);
                                        if (typeof raw !== "string") continue;
                                        const market =
                                            item.quote?.source === "custom"
                                                ? item.quote.marketUnitChaos
                                                : item.quote?.unitChaos;
                                        const chaos = Number(raw);
                                        if (
                                            !raw.trim() ||
                                            (market !== undefined && sameAmount(chaos, market))
                                        )
                                            delete next[item.name];
                                        else next[item.name] = chaos;
                                    }
                                    if (savePrices(next)) setEditingPrices(false);
                                }}
                            >
                                {editingPrices ? (
                                    <>
                                        <span className="text-muted-foreground">
                                            Enter your own unit price in chaos for any entry item or
                                            drop below. It applies to every boss that uses the item.
                                            Clear a price or enter the market price to use the
                                            market again.
                                        </span>
                                        <Button type="submit" size="sm">
                                            Apply prices
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setEditingPrices(false)}
                                        >
                                            Cancel
                                        </Button>
                                    </>
                                ) : (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setEditingPrices(true)}
                                    >
                                        Edit prices
                                    </Button>
                                )}
                            </form>
                            <ItemTable
                                key={`entries:${prices}`}
                                entries
                                title="Entry set"
                                items={selected.entries}
                                scales={details.entries}
                                divine={divine}
                                priceForm={editingPrices ? PRICE_FORM : undefined}
                            />
                            <h2 className="font-heading text-xl font-semibold">Expected drops</h2>
                            {selected.perKill.pricedLootChaos !== null && (
                                <p className="text-sm">
                                    {money(divine, selected.perKill.pricedLootChaos)} of priced loot
                                    per kill. {money(divine, selected.askOnlyChaosPerKill)} comes
                                    from merchant asks with zero likely sales in the observed 24
                                    hours.
                                </p>
                            )}
                            {invitation && (
                                <p className="text-sm">
                                    Additional drop chances use {selected.quantityBonus}% invitation
                                    quantity and cap at 100% per drop. An edited chance replaces
                                    this.
                                </p>
                            )}
                            <form
                                id={CHANCE_FORM}
                                aria-label="Drop chances"
                                className="flex flex-wrap items-center gap-3 text-sm"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    const data = new FormData(event.currentTarget);
                                    const edits: Record<string, number> = {};
                                    for (const row of selected.drops) {
                                        const raw = data.get(`chance:${row.name}`);
                                        if (typeof raw !== "string" || !raw.trim()) continue;
                                        const chance = Number(raw) / 100;
                                        if (!sameAmount(chance, row.ledgerQuantityPerKill))
                                            edits[row.name] = chance;
                                    }
                                    if (saveChances(selected.id, edits)) setEditingChances(false);
                                }}
                            >
                                {editingChances ? (
                                    <>
                                        <span className="text-muted-foreground">
                                            Enter each drop's chance per kill in the tables below.
                                            Guaranteed, Unique Pool and Awakened Gems each drop once
                                            per kill at most, so their chances cannot add up to more
                                            than 100%.
                                        </span>
                                        <Button type="submit" size="sm">
                                            Apply chances
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setEditingChances(false)}
                                        >
                                            Cancel
                                        </Button>
                                    </>
                                ) : (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => setEditingChances(true)}
                                    >
                                        Edit drop chances
                                    </Button>
                                )}
                                {edited[selected.id] && (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => saveChances(selected.id, null)}
                                    >
                                        Reset to Perandus Ledger chances
                                    </Button>
                                )}
                            </form>
                            <div className="grid items-start gap-x-6 gap-y-6 [grid-template-columns:repeat(auto-fit,minmax(min(100%,38rem),1fr))]">
                                {selected.poolValues.map((value) => (
                                    <ItemTable
                                        key={`${value.pool}:${chances}:${prices}`}
                                        chanceForm={editingChances ? CHANCE_FORM : undefined}
                                        priceForm={editingPrices ? PRICE_FORM : undefined}
                                        title={value.pool}
                                        poolValue={value}
                                        poolScale={details.pool}
                                        scales={details.drops}
                                        pricedLoot={selected.perKill.pricedLootChaos}
                                        items={selected.drops.filter(
                                            (item) => item.pool === value.pool,
                                        )}
                                        divine={divine}
                                    />
                                ))}
                            </div>
                        </>
                    )}
                </>
            ) : (
                <p role="status">
                    {(q || pricing !== "all") && leagues.includes(league)
                        ? "No bosses match this filter."
                        : leagues.length
                          ? "This league is unavailable. Choose a listed league."
                          : "No PoE 1 PC league has captured market prices yet."}
                </p>
            )}
            <p className="max-w-3xl text-sm text-muted-foreground">
                Prices use this league’s exchange trades and merchant asking prices. Merchant quotes
                use the newest listed hour in the last 24 completed hours. Likely sales are inferred
                from stash changes. Exchange volume shows units traded across its observed 24-hour
                window. Drop rates use the {result.rates.capturedOn} estimates from{" "}
                <a href={result.rates.source} className="text-primary underline">
                    Perandus Ledger
                </a>
                .
            </p>
        </main>
    );
}
