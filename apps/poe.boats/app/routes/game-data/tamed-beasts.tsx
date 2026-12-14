import { useState } from "react";
import { Link } from "react-router";
import { Input } from "~/components/ui/input";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { listTamedBeasts } from "~/lib/tamed-beasts";
import type { SiteHandle } from "~/routes/layouts/site";

export const handle = { section: "Game Data", sectionBadge: "PoE 2" } satisfies SiteHandle;
export function meta() {
    return [{ title: "Tamed Beast reservations · PoE 2 Game Data · POE.BOATS" }];
}

export default function TamedBeasts() {
    const { build, beasts } = listTamedBeasts();
    const [search, setSearch] = useState("");
    const query = search.trim().toLowerCase();
    const matches = beasts.filter((beast) => beast.name.toLowerCase().includes(query));
    return (
        <main className="container mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-8">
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
                </p>
            </header>
            <div className="space-y-2">
                <label htmlFor="beast-search" className="text-sm font-medium">
                    Find a beast
                </label>
                <Input
                    id="beast-search"
                    type="search"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                />
                <p role="status" className="text-sm text-muted-foreground">
                    {matches.length} of {beasts.length} beast types
                </p>
            </div>
            <Table aria-label="Tamed Beast base Spirit reservations">
                <TableHeader>
                    <TableRow>
                        <TableHead scope="col">Beast type</TableHead>
                        <TableHead scope="col">Rarity</TableHead>
                        <TableHead scope="col" className="text-right">
                            Base Spirit reserved
                        </TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {matches.map((beast) => (
                        <TableRow key={beast.name}>
                            <th scope="row" className="p-2 text-left font-medium">
                                {beast.name}
                            </th>
                            <TableCell>{beast.rarity}</TableCell>
                            <TableCell className="text-right tabular-nums">
                                {beast.baseSpiritPercent.length
                                    ? beast.baseSpiritPercent
                                          .map((value) => `${value}%`)
                                          .join(" / ")
                                    : "Unavailable in client"}
                            </TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
        </main>
    );
}
