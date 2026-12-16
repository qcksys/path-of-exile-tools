import { useId, useState } from "react";
import { LocalTime } from "~/components/local-time";
import { changeTone, ExchangeTrend } from "~/components/market-exchange";
import { Input } from "~/components/ui/input";
import { NativeSelect } from "~/components/ui/native-select";
import {
    checkExchangeRoute,
    type ExchangeRouteOptions,
    type ExchangeRouteResult,
} from "~/lib/exchange-routes";
import { DIVINE } from "~/lib/market-exchange";
import { formatRate, marketNumber } from "~/lib/market-number";
import { marketPriceChange } from "~/lib/market-price-change";
import { MARKET_PRICE_CURRENCY_NAMES } from "~/lib/market-price-currencies";

type Props = { route: ExchangeRouteResult["routes"][number]; options: ExchangeRouteOptions };
const signed = new Intl.NumberFormat("en", { signDisplay: "exceptZero" });

export function TradeDetails(props: Props) {
    const [open, setOpen] = useState(false);
    const { route, options } = props;
    const liquidWins = route.history.filter(
        (p) => p.gain !== null && p.gain > 0 && p.share !== null && p.share <= options.maxShare,
    ).length;
    return (
        <details onToggle={(e) => setOpen(e.currentTarget.open)} className="text-xs">
            <summary className="cursor-pointer text-primary hover:underline">
                Trade details · {route.observed}/6 hours priced · {liquidWins} wins within volume
                limit
            </summary>
            {open && <TradeHistory {...props} />}
        </details>
    );
}

function TradeHistory({ route, options }: Props) {
    const id = useId();
    const [buffer, setBuffer] = useState(String(options.buffer));
    const [adverse, setAdverse] = useState(false);
    const { legs, direct, history, minReceive } = route;
    const start = MARKET_PRICE_CURRENCY_NAMES[options.currency];
    const last = legs.at(-1)!;
    const valid = buffer !== "" && Number(buffer) >= 0 && Number(buffer) <= 99;
    const scenario = valid
        ? checkExchangeRoute(route, options.amount, Number(buffer), adverse)
        : null;
    return (
        <div className="mt-3 space-y-3 rounded-lg border bg-card p-3 tabular-nums">
            <p>
                To beat {direct ? "the direct trade" : "your starting amount"}, trade{" "}
                {marketNumber(legs.at(-2)!.amount)} {legs.at(-2)!.name} for at least{" "}
                <strong>
                    {marketNumber(minReceive)} {last.name}
                </strong>{" "}
                after the buffer.
            </p>
            {[...legs, ...(direct ? [direct] : [])].map((leg, index) => {
                const prev = leg === direct ? undefined : legs[index - 1];
                const input = prev?.amount ?? options.amount;
                const rates = history.map((p) => p.rates[index] ?? null);
                return (
                    <div
                        className="grid gap-1 border-t pt-2 sm:grid-cols-[1fr_auto] sm:gap-x-4"
                        key={index === legs.length ? "direct" : leg.itemId}
                    >
                        <p className="font-semibold">
                            {leg === direct ? "Direct" : `Trade ${index + 1}`} ·{" "}
                            {marketNumber(input)} {prev?.name ?? start} → {marketNumber(leg.amount)}{" "}
                            {leg.name}
                        </p>
                        <span className="flex items-center gap-2 sm:row-span-2">
                            6h{" "}
                            <ExchangeTrend
                                history={rates}
                                change={marketPriceChange(rates)}
                                currency={leg.itemId === DIVINE ? "divine" : undefined}
                            />
                        </span>
                        <p>
                            Per unit · {formatRate(leg.rate)} average ·{" "}
                            {leg.low && leg.high
                                ? `${formatRate(leg.low)} – ${formatRate(leg.high)} low to high`
                                : "Range unavailable"}
                        </p>
                        <p className="text-muted-foreground">
                            Hourly volume · {marketNumber(leg.inputVolume)} →{" "}
                            {marketNumber(leg.outputVolume)} ·{" "}
                            {marketNumber((input * 100) / leg.inputVolume)}% needed
                        </p>
                    </div>
                );
            })}
            <div>
                <h3 className="mb-2 font-semibold">Last six hours · gain in {last.name}</h3>
                <div className="grid grid-cols-3 gap-1 lg:grid-cols-6">
                    {history.map((point) => (
                        <div
                            key={point.hour}
                            className="rounded-md bg-muted/50 px-1.5 py-2 text-center"
                        >
                            <LocalTime at={point.hour * 1000} timeOnly />
                            <p
                                className={
                                    point.gain === null
                                        ? "text-muted-foreground"
                                        : changeTone(point.gain)
                                }
                            >
                                {point.gain === null ? "—" : signed.format(point.gain)}
                            </p>
                            <span className="text-muted-foreground">
                                {point.share === null
                                    ? "No quote"
                                    : point.share > options.maxShare
                                      ? "Over limit"
                                      : `${marketNumber(point.share)}%`}
                            </span>
                        </div>
                    ))}
                </div>
            </div>
            <div className="flex flex-wrap items-end gap-3 border-t pt-3">
                <label htmlFor={`${id}-rates`}>
                    Test rates
                    <NativeSelect
                        id={`${id}-rates`}
                        className="mt-1 block px-2"
                        value={adverse ? "adverse" : "mean"}
                        onChange={(e) => setAdverse(e.target.value === "adverse")}
                    >
                        <option value="mean">Hourly averages</option>
                        <option value="adverse">Adverse extremes</option>
                    </NativeSelect>
                </label>
                <label htmlFor={`${id}-buffer`}>
                    Test buffer %
                    <Input
                        id={`${id}-buffer`}
                        className="mt-1 w-24"
                        type="number"
                        min="0"
                        max="99"
                        step="0.1"
                        value={buffer}
                        onChange={(e) => setBuffer(e.target.value)}
                    />
                </label>
                <output className="pb-1 font-semibold">
                    {!valid
                        ? "Enter 0 to 99%"
                        : !scenario
                          ? "Missing range"
                          : scenario.failed !== undefined
                            ? `No whole output on trade ${scenario.failed}`
                            : `${marketNumber(scenario.received)} ${last.name} · ${signed.format(scenario.gain)} gain${scenario.share > options.maxShare ? " · Over volume limit" : ""}`}
                </output>
            </div>
            <p className="text-muted-foreground">
                The stress test uses the latest hour’s low on each trade
                {direct ? " and high on the direct purchase" : ""}. Those prices may have occurred
                at different times. Check live quantities and gold costs in game.
            </p>
        </div>
    );
}
