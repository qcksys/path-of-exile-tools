import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { NativeSelect } from "~/components/ui/native-select";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { type BeastFilters, beastFilters, listTamedBeasts } from "~/lib/tamed-beasts";
import type { SiteHandle } from "~/routes/layouts/site";

export const handle = { section: "Game Data", sectionBadge: "PoE 2" } satisfies SiteHandle;
export function meta() {
    return [{ title: "Tamed Beast reservations · PoE 2 Game Data · POE.BOATS" }];
}

const total = listTamedBeasts().beasts.length;
const headings = [
    ["name", "Beast type"],
    ["rarity", "Rarity"],
    ["area", "Area"],
    ["spirit", "Base Spirit reserved"],
] as const;

export default function TamedBeasts() {
    const [params, setParams] = useSearchParams();
    const filters = beastFilters.safeParse(Object.fromEntries(params)).data ?? {};
    const { build, icon, beasts } = listTamedBeasts(filters);
    const update = (values: Partial<Record<keyof BeastFilters, string>>) => {
        const next = new URLSearchParams(params);
        for (const [key, value] of Object.entries(values)) {
            if (value) next.set(key, value);
            else next.delete(key);
        }
        setParams(next, { replace: true, preventScrollReset: true });
    };
    return (
        <main className="container mx-auto w-full max-w-5xl flex-1 space-y-6 px-4 py-8">
            <header className="space-y-2">
                <Link to="/2/game-data" className="text-sm text-muted-foreground underline">
                    Game Data
                </Link>
                <h1 className="font-heading text-3xl font-bold">Tamed Beast companions</h1>
                <p>
                    Capturing a beast costs Mana. Summoning it reserves a percentage of your maximum
                    Spirit. The table shows the base reservation before modifiers, including
                    different costs for variants with the same name. Unique beasts require The
                    Natural Order.
                </p>
                <p className="text-sm text-muted-foreground">
                    PoE 2 client {build} ·{" "}
                    <a className="underline" href="https://poe2db.tw/us/Tame_Beast">
                        Tame Beast skill
                    </a>{" "}
                    ·{" "}
                    <a className="underline" href="https://pathofmuffins.com/companions">
                        Companion index
                    </a>
                    {" · "}Portraits and linked areas from the{" "}
                    <a className="underline" href="https://www.poe2wiki.net/">
                        PoE 2 Wiki
                    </a>
                </p>
            </header>
            <div className="grid grid-cols-2 items-end gap-3 rounded-xl border bg-card p-4 text-sm sm:grid-cols-[2fr_1fr_1fr_1fr_auto]">
                <label htmlFor="beast-search" className="col-span-2 space-y-1.5 sm:col-span-1">
                    Find a beast
                    <Input
                        id="beast-search"
                        type="search"
                        placeholder="Name or area"
                        maxLength={100}
                        value={filters.q ?? ""}
                        onChange={(event) => update({ q: event.target.value })}
                    />
                </label>
                <label htmlFor="beast-rarity" className="space-y-1.5">
                    Rarity
                    <NativeSelect
                        id="beast-rarity"
                        className="block h-8 w-full px-2"
                        value={filters.rarity ?? ""}
                        onChange={(e) => update({ rarity: e.target.value })}
                    >
                        <option value="">All rarities</option>
                        <option>Rare</option>
                        <option>Unique</option>
                    </NativeSelect>
                </label>
                <label htmlFor="beast-region" className="space-y-1.5">
                    Region
                    <NativeSelect
                        id="beast-region"
                        className="block h-8 w-full px-2"
                        value={filters.act ?? ""}
                        onChange={(e) => update({ act: e.target.value })}
                    >
                        <option value="">All areas</option>
                        {[1, 2, 3, 4, 5, 6].map((act) => (
                            <option value={act} key={act}>
                                Act {act}
                            </option>
                        ))}
                        <option value="atlas">Atlas</option>
                    </NativeSelect>
                </label>
                <label htmlFor="beast-spirit" className="space-y-1.5">
                    Max Spirit %
                    <Input
                        id="beast-spirit"
                        type="number"
                        min="0"
                        max="100"
                        step="0.1"
                        placeholder="Any"
                        value={filters.maxSpirit ?? ""}
                        onChange={(e) =>
                            update({
                                maxSpirit: e.target.value
                                    ? String(Math.min(100, Math.max(0, Number(e.target.value))))
                                    : "",
                            })
                        }
                    />
                </label>
                <Button
                    variant="outline"
                    onClick={() => setParams({}, { replace: true, preventScrollReset: true })}
                >
                    Reset
                </Button>
            </div>
            <div className="space-y-2">
                <p role="status" className="text-sm text-muted-foreground">
                    {beasts.length} of {total} beast types · Spirit filters and sorting use the
                    lowest variant cost.
                </p>
                <Table aria-label="Tamed Beast base Spirit reservations" className="max-md:block">
                    <TableHeader className="bg-muted/40 max-md:block">
                        <TableRow className="max-md:flex max-md:flex-wrap max-md:items-center max-md:justify-between max-md:[&_th]:h-auto max-md:[&_th]:px-0 max-md:py-1">
                            {headings.map(([key, label]) => {
                                const active = (filters.sort ?? "name") === key;
                                const desc = active && filters.order === "desc";
                                const Icon = active ? (desc ? ArrowDown : ArrowUp) : ArrowUpDown;
                                return (
                                    <TableHead
                                        key={key}
                                        scope="col"
                                        className={key === "spirit" ? "text-right" : ""}
                                        aria-sort={
                                            active ? (desc ? "descending" : "ascending") : "none"
                                        }
                                    >
                                        <Button
                                            aria-label={label}
                                            variant="ghost"
                                            size="xs"
                                            onClick={() =>
                                                update({
                                                    sort: key,
                                                    order: active && !desc ? "desc" : "asc",
                                                })
                                            }
                                        >
                                            {key === "spirit" ? (
                                                <>
                                                    <span className="md:hidden">Spirit</span>
                                                    <span className="hidden md:inline">
                                                        {label}
                                                    </span>
                                                </>
                                            ) : (
                                                label
                                            )}
                                            <Icon
                                                aria-hidden="true"
                                                className={
                                                    active
                                                        ? "text-primary"
                                                        : "text-muted-foreground"
                                                }
                                            />
                                        </Button>
                                    </TableHead>
                                );
                            })}
                        </TableRow>
                    </TableHeader>
                    <TableBody className="max-md:block">
                        {beasts.map((beast) => {
                            const locations = beast.areas.map((area) => (
                                <div key={`${area.act}:${area.name}`}>
                                    {area.wiki ? (
                                        <a
                                            href={`https://www.poe2wiki.net/wiki/${encodeURIComponent(beast.name.replaceAll(" ", "_"))}`}
                                            className="underline"
                                        >
                                            {area.name}
                                        </a>
                                    ) : (
                                        area.name
                                    )}
                                    <span className="ml-1.5 whitespace-nowrap text-xs text-muted-foreground">
                                        {area.act ? `Act ${area.act}` : "Atlas"} · Lv. {area.level}
                                    </span>
                                </div>
                            ));
                            return (
                                <TableRow
                                    key={beast.name}
                                    className="max-md:grid max-md:grid-cols-[minmax(0,1fr)_auto] max-md:items-center max-md:[&>td:nth-child(2)]:text-right"
                                >
                                    <th scope="row" className="p-2 text-left font-medium">
                                        <div className="flex items-center gap-3 md:min-w-44">
                                            <img
                                                loading="lazy"
                                                alt=""
                                                width={44}
                                                height={44}
                                                src={beast.portrait ?? icon}
                                                onError={(e) => {
                                                    if (e.currentTarget.src !== icon)
                                                        e.currentTarget.src = icon;
                                                }}
                                                className={`size-11 shrink-0 rounded-md border bg-muted/50 ${beast.portrait ? "object-cover" : "object-contain p-1.5"}`}
                                            />
                                            {beast.name}
                                        </div>
                                    </th>
                                    <TableCell
                                        className={
                                            beast.rarity === "Unique"
                                                ? "text-orange-500"
                                                : "text-muted-foreground"
                                        }
                                    >
                                        {beast.rarity}
                                    </TableCell>
                                    <TableCell className="whitespace-normal max-md:pt-0 md:min-w-48">
                                        {locations.length
                                            ? locations
                                            : (beast.encounter ?? "Area unknown")}
                                    </TableCell>
                                    <TableCell className="text-right font-medium tabular-nums max-md:max-w-28 max-md:pt-0 max-md:whitespace-normal">
                                        {beast.baseSpiritPercent.length
                                            ? beast.baseSpiritPercent
                                                  .map((value) => `${value}%`)
                                                  .join(" / ")
                                            : "Unavailable in client"}
                                    </TableCell>
                                </TableRow>
                            );
                        })}
                        {!beasts.length && (
                            <TableRow>
                                <TableCell
                                    colSpan={4}
                                    className="h-24 text-center text-muted-foreground"
                                >
                                    No beasts match these filters.
                                </TableCell>
                            </TableRow>
                        )}
                    </TableBody>
                </Table>
            </div>
        </main>
    );
}
