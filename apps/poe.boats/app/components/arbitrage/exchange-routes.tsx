import { ArrowRight } from "lucide-react";
import { Form, Link, useNavigation } from "react-router";
import { VolumeQueryFields } from "~/components/arbitrage/volume-query-fields";
import { ItemName } from "~/components/item-art";
import { LocalTime } from "~/components/local-time";
import { Poe2OrbRates } from "~/components/poe2-orb-rates";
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
import type { ExchangeRouteOptions, ExchangeRouteResult } from "~/lib/exchange-routes";
import { MARKET_PRICE_CURRENCY_NAMES } from "~/lib/market-price-currencies";
import { poe2MarketExchangeLink } from "~/schemas/market";

export type ExchangeRoutesData = {
    options: ExchangeRouteOptions;
    result: ExchangeRouteResult;
    invalid: boolean;
};

const percent = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });
const quantity = new Intl.NumberFormat("en");
const fields = [
    ["amount", "Starting amount", 1, 1_000_000, 1],
    ["buffer", "Buffer per trade %", 0, 99, 0.1],
    ["maxShare", "Max volume share %", 0.01, 100, 0.01],
    ["minWins", "Min. wins in 6 hours", 0, 6, 1],
] as const;

export function ExchangeRoutes({ data }: { data: ExchangeRoutesData }) {
    const { result, options, invalid } = data;
    const { league, latestHour, pairCount, total, routes } = result;
    const loading = useNavigation().state !== "idle";
    const compare = options.mode === "compare";
    const start = MARKET_PRICE_CURRENCY_NAMES[options.currency];
    return (
        <section className="space-y-4">
            {league && <Poe2OrbRates data={result.orbRates} />}
            <Form
                key={JSON.stringify(options)}
                method="get"
                preventScrollReset
                className="grid grid-cols-2 items-end gap-3 rounded-xl border bg-card p-4 text-sm lg:grid-cols-4"
            >
                <Input type="hidden" name="tab" value="exchange" />
                <Input type="hidden" name="league" value={league} />
                <VolumeQueryFields />
                <label htmlFor="exchange-mode" className="col-span-2 space-y-1.5 sm:col-span-1">
                    Strategy
                    <NativeSelect
                        id="exchange-mode"
                        name="mode"
                        className="block h-8 w-full px-2"
                        defaultValue={options.mode}
                    >
                        <option value="loop">Round trip</option>
                        <option value="compare">Direct vs two trades</option>
                    </NativeSelect>
                </label>
                <label htmlFor="exchange-currency" className="space-y-1.5">
                    Starting currency
                    <NativeSelect
                        id="exchange-currency"
                        name="currency"
                        className="block h-8 w-full px-2"
                        defaultValue={options.currency}
                    >
                        {(["exalted", "chaos", "divine"] as const).map((currency) => (
                            <option key={currency} value={currency}>
                                {MARKET_PRICE_CURRENCY_NAMES[currency]}
                            </option>
                        ))}
                    </NativeSelect>
                </label>
                {fields.map(([key, label, min, max, step]) => (
                    <label htmlFor={`exchange-${key}`} className="space-y-1.5" key={key}>
                        {label}
                        <Input
                            id={`exchange-${key}`}
                            type="number"
                            name={key}
                            min={min}
                            max={max}
                            step={step}
                            required
                            defaultValue={options[key]}
                        />
                    </label>
                ))}
                <label htmlFor="exchange-search" className="space-y-1.5">
                    Item on route
                    <Input
                        id="exchange-search"
                        type="search"
                        name="q"
                        maxLength={100}
                        defaultValue={options.q}
                        placeholder="Any item"
                    />
                </label>
                <Button type="submit" className="col-span-2 sm:col-span-1" disabled={loading}>
                    {loading ? "Checking trades…" : "Find routes"}
                </Button>
            </Form>
            {invalid && (
                <p role="alert">Some filters were invalid. Showing the default settings.</p>
            )}
            <div className="space-y-1">
                <h2 className="font-heading text-xl font-semibold">
                    {compare ? "Direct vs two trades" : "Round trips"} ·{" "}
                    {quantity.format(options.amount)} × {start}
                </h2>
                <p className="text-sm text-muted-foreground" role="status">
                    {total > routes.length
                        ? `Top ${routes.length} of ${total} routes`
                        : `${total} routes`}{" "}
                    · {quantity.format(pairCount)} pairs · Hour starting{" "}
                    <LocalTime at={latestHour * 1000} />
                </p>
                <p className="text-sm">
                    {compare
                        ? "Gain is the extra quantity received through a second currency compared with a direct trade."
                        : "Gain is the amount returned above your starting currency after three trades."}{" "}
                    Each trade uses the same hour’s average rate, subtracts the buffer and rounds
                    down to whole items. Gold costs and live order availability are unknown.
                </p>
            </div>
            {!league ? (
                <p role="alert">Select a league with exchange data.</p>
            ) : !pairCount ? (
                <p role="status">
                    No completed pairs in this hour. Check back after the exchange updates.
                </p>
            ) : routes.length ? (
                <Table aria-label="Currency exchange routes" className="max-sm:block">
                    <TableHeader className="bg-muted/40 max-sm:sr-only">
                        <TableRow>
                            <TableHead>Trades in order</TableHead>
                            <TableHead className="text-right">
                                {compare ? "Direct" : "Return"}
                            </TableHead>
                            <TableHead className="text-right">Gain</TableHead>
                            <TableHead className="text-right">Max share</TableHead>
                            <TableHead className="text-right">Wins / 6h</TableHead>
                        </TableRow>
                    </TableHeader>
                    <TableBody className="max-sm:block">
                        {routes.map(
                            ({
                                legs,
                                direct,
                                gain,
                                minReceive,
                                percent: change,
                                share,
                                wins,
                                observed,
                            }) => {
                                const last = legs.at(-1)!;
                                return (
                                    <TableRow
                                        key={legs.map((l) => l.itemId).join("|")}
                                        className="max-sm:grid max-sm:grid-cols-4"
                                    >
                                        <TableCell className="min-w-52 space-y-2 py-3 whitespace-normal max-sm:col-span-4">
                                            <div className="flex flex-wrap items-center gap-2">
                                                {legs.map((leg, i) => (
                                                    <span
                                                        key={leg.itemId}
                                                        className="inline-flex items-center gap-2"
                                                    >
                                                        {i > 0 && (
                                                            <ArrowRight
                                                                aria-hidden="true"
                                                                className="size-4 shrink-0 text-muted-foreground"
                                                            />
                                                        )}
                                                        <Link
                                                            className="hover:underline"
                                                            to={poe2MarketExchangeLink(
                                                                {
                                                                    league,
                                                                    days: "7",
                                                                    category: "all",
                                                                    q: "",
                                                                },
                                                                leg.itemId,
                                                            )}
                                                        >
                                                            <ItemName
                                                                game="poe2"
                                                                id={leg.itemId}
                                                                name={leg.name}
                                                                label={`${quantity.format(leg.amount)} × ${leg.name}`}
                                                            />
                                                        </Link>
                                                    </span>
                                                ))}
                                            </div>
                                            <details className="text-xs text-muted-foreground">
                                                <summary className="cursor-pointer">
                                                    Check final trade · {observed} of 6 hours priced
                                                </summary>
                                                <p className="mt-2 font-medium text-foreground">
                                                    To beat{" "}
                                                    {compare
                                                        ? "the direct trade"
                                                        : "your starting amount"}
                                                    , trade {quantity.format(legs.at(-2)!.amount)}{" "}
                                                    {legs.at(-2)!.name} for at least{" "}
                                                    {quantity.format(minReceive)} {last.name} after
                                                    the buffer.
                                                </p>
                                                <p className="mt-2 font-semibold">
                                                    Hourly volume per pair
                                                </p>
                                                <ul className="mt-2 space-y-1">
                                                    {legs.map((leg, i) => (
                                                        <li key={leg.itemId}>
                                                            {quantity.format(leg.inputVolume)}{" "}
                                                            {legs[i - 1]?.name ?? start} →{" "}
                                                            {quantity.format(leg.outputVolume)}{" "}
                                                            {leg.name}
                                                        </li>
                                                    ))}
                                                    {direct && (
                                                        <li>
                                                            Direct ·{" "}
                                                            {quantity.format(direct.inputVolume)}{" "}
                                                            {start} →{" "}
                                                            {quantity.format(direct.outputVolume)}{" "}
                                                            {direct.name}
                                                        </li>
                                                    )}
                                                </ul>
                                            </details>
                                        </TableCell>
                                        <TableCell className="text-right tabular-nums">
                                            <span className="block text-xs text-muted-foreground sm:hidden">
                                                {compare ? "Direct" : "Return"}
                                            </span>
                                            {quantity.format((direct ?? last).amount)}
                                        </TableCell>
                                        <TableCell
                                            className={`text-right font-semibold tabular-nums ${gain > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`}
                                        >
                                            <span className="block text-xs font-normal text-muted-foreground sm:hidden">
                                                Gain
                                            </span>
                                            {gain > 0 ? "+" : ""}
                                            {quantity.format(gain)}
                                            <div className="text-xs">{percent.format(change)}%</div>
                                        </TableCell>
                                        <TableCell className="text-right tabular-nums">
                                            <span className="block text-xs text-muted-foreground sm:hidden">
                                                Max share
                                            </span>
                                            {share < 0.01 ? "<0.01" : percent.format(share)}%
                                        </TableCell>
                                        <TableCell className="text-right tabular-nums">
                                            <span className="block text-xs text-muted-foreground sm:hidden">
                                                Wins / 6h
                                            </span>
                                            {wins} / 6
                                        </TableCell>
                                    </TableRow>
                                );
                            },
                        )}
                    </TableBody>
                </Table>
            ) : (
                <p role="status" className="rounded-lg border p-6 text-sm">
                    No routes match. Try a smaller amount, raise the volume limit or set minimum
                    wins to zero to include losses.
                </p>
            )}
            <p className="text-sm text-muted-foreground">
                Max share is the largest percentage of a pair’s hourly volume needed for the trade,
                including the direct comparison. Wins count positive results with this budget and
                buffer over the last six completed hours. Missing hours never count as wins. A
                minimum above zero also requires a gain in the latest hour. Confirm every rate in
                game before trading.
            </p>
        </section>
    );
}
