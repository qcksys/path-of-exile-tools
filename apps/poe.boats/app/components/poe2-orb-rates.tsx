import { ItemName } from "~/components/item-art";
import { LocalTime } from "~/components/local-time";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { MARKET_PRICE_CURRENCY_NAMES } from "~/lib/market-price-currencies";
import type { OrbRates } from "~/lib/poe2-orb-rates";

const orbs = [
    ["chaos", "Chaos"],
    ["exalted", "Exalt"],
    ["divine", "Divine"],
    ["annul", "Annul"],
] as const;
const format = new Intl.NumberFormat("en", { maximumSignificantDigits: 4 });

export function formatRate(rate: number) {
    return rate < 1 ? `1/${format.format(1 / rate)}` : format.format(rate);
}

export function Poe2OrbRates({ data }: { data: OrbRates }) {
    const { hour, rates } = data;
    return (
        <section className="grid overflow-hidden rounded-xl border bg-card lg:grid-cols-[16rem_minmax(0,1fr)]">
            <header className="flex flex-col justify-center gap-1 border-b bg-muted/30 px-4 py-3 lg:border-r lg:border-b-0">
                <h2 className="font-heading text-lg font-semibold">Orb exchange rates</h2>
                <p className="text-sm">Read across. 1/6 means give 6 to get 1.</p>
                <p className="text-xs text-muted-foreground lg:mt-2">
                    Direct trade averages for the hour starting <LocalTime at={hour * 1000} />
                </p>
            </header>
            {rates.length ? (
                <Table aria-label="Orb exchange rates" className="text-xs tabular-nums sm:text-sm">
                    <TableHeader>
                        <TableRow>
                            <TableHead className="h-8 pl-3 text-muted-foreground">
                                Give 1 →
                            </TableHead>
                            {orbs.map(([id, label]) => (
                                <TableHead
                                    key={id}
                                    scope="col"
                                    className="h-8 px-1 text-right last:pr-3 sm:px-3"
                                    title={MARKET_PRICE_CURRENCY_NAMES[id]}
                                >
                                    <span className="[&>span]:gap-1 max-sm:[&>span]:flex-col [&_[data-item-art]]:size-5 [&_[data-item-art]]:border-0 [&_[data-item-art]]:bg-transparent [&_[data-item-art]]:p-0">
                                        <ItemName
                                            game="poe2"
                                            name={MARKET_PRICE_CURRENCY_NAMES[id]}
                                            label={label}
                                        />
                                    </span>
                                </TableHead>
                            ))}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {orbs.map(([from, label]) => (
                            <TableRow key={from}>
                                <th
                                    scope="row"
                                    className="py-1 pl-3 text-left font-medium max-sm:[&_[data-item-art]]:hidden"
                                >
                                    <ItemName
                                        game="poe2"
                                        name={MARKET_PRICE_CURRENCY_NAMES[from]}
                                        label={label}
                                    />
                                </th>
                                {orbs.map(([to]) => {
                                    const rate = rates.find(
                                        (r) => r.from === from && r.to === to,
                                    )?.rate;
                                    return (
                                        <TableCell
                                            key={to}
                                            className="px-1 py-1.5 text-right last:pr-3 sm:px-3"
                                        >
                                            {from === to ? (
                                                <span className="text-muted-foreground">1</span>
                                            ) : rate ? (
                                                formatRate(rate)
                                            ) : (
                                                <span
                                                    className="text-muted-foreground"
                                                    title="No direct trades"
                                                >
                                                    —
                                                </span>
                                            )}
                                        </TableCell>
                                    );
                                })}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            ) : (
                <p className="self-center p-4 text-sm text-muted-foreground">
                    No direct orb trades in this hour.
                </p>
            )}
        </section>
    );
}
