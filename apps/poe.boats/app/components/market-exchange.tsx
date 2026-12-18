import { createContext, type ReactNode, useContext, useState } from "react";
import { Link } from "react-router";
import { CurrencyLabel } from "~/components/currency-label";
import { ItemArt } from "~/components/item-art";
import { ItemTooltip } from "~/components/item-tooltip";
import { Button } from "~/components/ui/button";
import { useItemPresentations } from "~/hooks/use-item-presentations";
import { findItemPresentation } from "~/lib/item-presentation";
import { DIVINE, type MarketExchangeRow } from "~/lib/market-exchange";
import { marketPriceNumber, marketNumber as number } from "~/lib/market-number";
import {
    type ChangeWindow,
    MARKET_PRICE_WINDOWS,
    type MarketPriceTrend,
} from "~/lib/market-price-change";
import {
    MARKET_PRICE_CURRENCIES,
    MARKET_PRICE_CURRENCY_NAMES,
    type MarketPriceCurrency,
    type MarketPriceRates,
} from "~/lib/market-price-currencies";
import { cn } from "~/lib/utils";

type Game = "poe1" | "poe2";

export function ExchangePricingNote({ game }: { game: Game }) {
    return (
        <p className="mt-3 max-w-4xl">
            The value uses the cheapest qualifying{" "}
            {game === "poe1" ? "Chaos or Divine" : "Exalted, Chaos, Annulment or Divine"} pair in
            the latest completed hour. “Via” identifies the pair. We compare active hours and item
            volume over seven days, then volume in the latest hour. Each must reach 10% of the
            busiest qualifying market. If no pair qualifies this hour, we show the latest available
            daily average from those seven days.
        </p>
    );
}

export const EXCHANGE_UNIT_NAMES = { chaos: "Chaos Orb", exalted: "Exalted Orb" } as const;

/**
 * Adaptive shows divine once a value is worth at least one divine, otherwise the exchange unit;
 * the others show one of the game's price currencies.
 */
export function exchangeDisplays(game: Game) {
    return {
        adaptive: "Adaptive",
        ...Object.fromEntries(
            MARKET_PRICE_CURRENCIES[game].map((currency) => [
                currency,
                MARKET_PRICE_CURRENCY_NAMES[currency],
            ]),
        ),
    } as Record<ExchangeDisplay, string>;
}
export type ExchangeDisplay = "adaptive" | MarketPriceCurrency;
type CurrencyAmount = { amount: number; currency: string };

/** A value in the game's exchange unit, restated in the chosen display currency at `rates`. */
export function exchangePrice(
    price: number,
    rates: MarketPriceRates,
    display: ExchangeDisplay,
    game: Game,
): CurrencyAmount & { equivalent?: CurrencyAmount } {
    const [unit] = MARKET_PRICE_CURRENCIES[game];
    if (display !== "adaptive") {
        const rate = rates[display];
        return rate
            ? { amount: price * rate, currency: display }
            : { amount: price, currency: unit };
    }
    const divine = rates.divine;
    if (!divine) return { amount: price, currency: unit };
    if (price * divine >= 1)
        return {
            amount: price * divine,
            currency: "divine",
            equivalent: { amount: price, currency: unit },
        };
    return {
        amount: price,
        currency: unit,
        equivalent: { amount: price * divine, currency: "divine" },
    };
}

/** `exchangePrice` as text, e.g. `1,132.67 divine ≈ 384,214 chaos`, for chart tooltips. */
export function exchangePriceText(
    price: number,
    rates: MarketPriceRates,
    display: ExchangeDisplay,
    game: Game,
) {
    const shown = exchangePrice(price, rates, display, game);
    const text = ({ amount, currency }: CurrencyAmount) =>
        `${number(amount, currency)} ${currency}`;
    return shown.equivalent ? `${text(shown)} ≈ ${text(shown.equivalent)}` : text(shown);
}

const MarketDisplayContext = createContext<
    [ExchangeDisplay, (display: ExchangeDisplay) => void] | null
>(null);

/** Shares one value display across a game's market pages, so it persists between list and detail. */
export function MarketDisplayProvider({ children }: { children: ReactNode }) {
    const state = useState<ExchangeDisplay>("divine");
    return <MarketDisplayContext.Provider value={state}>{children}</MarketDisplayContext.Provider>;
}

/** The shared value display, or a local one outside a `MarketDisplayProvider`. */
export function useMarketDisplay() {
    const local = useState<ExchangeDisplay>("divine");
    return useContext(MarketDisplayContext) ?? local;
}

/** Buttons choosing how values are shown, in the game's price currencies. */
export function ExchangeDisplayPicker({ game, className }: { game: Game; className?: string }) {
    const [display, onChange] = useMarketDisplay();
    const displays = exchangeDisplays(game);
    return (
        <fieldset
            className={cn(
                "flex flex-wrap items-center gap-2 text-xs text-muted-foreground",
                className,
            )}
        >
            <legend className="sr-only">Value display</legend>
            Show values in
            {(Object.keys(displays) as ExchangeDisplay[]).map((option) => (
                <Button
                    key={option}
                    type="button"
                    size="xs"
                    variant={display === option ? "secondary" : "ghost"}
                    aria-pressed={display === option}
                    onClick={() => onChange(option)}
                >
                    {displays[option]}
                </Button>
            ))}
        </fieldset>
    );
}

/** A value in the game's exchange unit, shown in the shared value display. */
export function ExchangePrice({
    price: value,
    rates,
    game,
    itemsPerCurrency = false,
}: {
    price: number;
    rates: MarketPriceRates;
    game: Game;
    itemsPerCurrency?: boolean;
}) {
    const [display] = useMarketDisplay();
    const price = exchangePrice(value, rates, display, game);
    const formatAmount = (amount: number, currency: string) => {
        if (!itemsPerCurrency) return number(amount, currency);
        if (amount > 0 && (currency === "divine" ? amount <= 0.5 : amount < 1))
            return `${number(1 / amount)} per`;
        return currency === "divine" && amount < 0.995 ? marketPriceNumber(amount) : number(amount);
    };
    return (
        <>
            {formatAmount(price.amount, price.currency)}{" "}
            <CurrencyLabel currency={price.currency} game={game} />
            {price.equivalent ? (
                <span className="ml-2 text-xs font-normal text-muted-foreground">
                    ≈ {formatAmount(price.equivalent.amount, price.equivalent.currency)}{" "}
                    <CurrencyLabel currency={price.equivalent.currency} game={game} iconOnly />
                </span>
            ) : null}
        </>
    );
}

/** An exchange item's art and name, looked up by its item ID. */
export function ExchangeItemName({
    itemId,
    name,
    game,
    iconOnly = false,
    className,
    artClassName,
    to,
}: {
    itemId: string;
    name: string;
    game: Game;
    iconOnly?: boolean;
    className?: string;
    artClassName?: string;
    to?: string;
}) {
    const art = findItemPresentation(useItemPresentations(game), itemId, name)?.art;
    const content = (
        <>
            <ItemArt src={art ?? ""} name={name} className={artClassName} decorative />
            <span className={iconOnly ? "sr-only" : undefined}>{name}</span>
        </>
    );
    const style = cn("inline-flex items-center gap-2 align-middle", className);
    return (
        <ItemTooltip openOnClick={!to} item={{ itemId, name }} game={game}>
            {to ? (
                <Link to={to} className={style}>
                    {content}
                </Link>
            ) : (
                <Button
                    variant="ghost"
                    className={cn("h-auto p-0 text-[length:inherit] font-[inherit]", style)}
                    title=""
                    aria-label={`Inspect ${name}`}
                >
                    {content}
                </Button>
            )}
        </ItemTooltip>
    );
}

export function exchangeChange(change: number) {
    return `${change > 0 ? "+" : ""}${Math.round(change * 100)}%`;
}

/** Rises in green, falls in red, and a change that rounds to 0% muted. */
export function changeTone(change: number) {
    if (Math.round(change * 100) === 0) return "text-muted-foreground";
    return change > 0 ? "text-success" : "text-destructive";
}

/** An exchange row's prices and changes as a price trend. */
export function exchangeTrend(row: MarketExchangeRow, inDivines: boolean): MarketPriceTrend {
    if (inDivines) return row.divineTrend;
    return {
        hourly: row.hourly,
        sixHourly: row.sixHourly,
        daily: row.history,
        change24h: row.change24h,
        change3d: row.change3d,
        change7d: row.change,
    };
}

/** The latest 24 hours', 3 days' and 7 days' prices, each as a sparkline and its change. */
export function MarketPriceTrends({
    trend,
    selected,
    currency,
}: {
    trend: MarketPriceTrend;
    selected?: ChangeWindow;
    currency: string;
}) {
    return (
        <dl className="grid grid-cols-[auto_auto] items-center gap-x-3 gap-y-1">
            {MARKET_PRICE_WINDOWS.map((window) => (
                <div key={window.key} className="contents">
                    <dt
                        className={cn(
                            "text-xs font-normal text-muted-foreground",
                            selected === window.label && "font-semibold text-primary",
                        )}
                    >
                        <abbr
                            title={
                                window.label === "3d"
                                    ? "Last 3 days in six-hour blocks"
                                    : `Last ${window.name}`
                            }
                            className="no-underline"
                        >
                            {window.label}
                        </abbr>
                    </dt>
                    <dd className={selected === window.label ? "rounded bg-primary/10" : ""}>
                        <ExchangeTrend
                            history={window.points(trend)}
                            change={trend[window.key]}
                            currency={currency}
                        />
                    </dd>
                </div>
            ))}
        </dl>
    );
}

/** A sparkline of prices and the change across them. */
export function ExchangeTrend({
    history,
    change,
    currency,
}: {
    history: (number | null)[];
    change: number | null;
    currency?: string;
}) {
    const points = history.flatMap((value, index) => (value === null ? [] : [{ index, value }]));
    const tone =
        change === null || Math.round(change * 100) === 0
            ? "text-muted-foreground"
            : change > 0
              ? "text-success"
              : "text-destructive";
    if (points.length < 2) return <span className="text-xs text-muted-foreground">—</span>;
    const values = points.map((point) => point.value);
    const low = Math.min(...values);
    const span = Math.max(...values) - low || 1;
    const width = 64;
    const height = 20;
    const path = points
        .map(({ index, value }) => {
            const x = (index / (history.length - 1)) * width;
            const y = height - 2 - ((value - low) / span) * (height - 4);
            const start = history[index - 1] == null;
            const isolated = start && history[index + 1] == null;
            return `${start ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}${isolated ? "h0.1" : ""}`;
        })
        .join(" ");
    return (
        <span
            className={cn("inline-flex items-center gap-2", tone)}
            title={`${points.length}/${history.length} priced · Low ${number(low, currency)} · High ${number(Math.max(...values), currency)}`}
        >
            <svg
                viewBox={`0 0 ${width} ${height}`}
                width={width}
                height={height}
                aria-hidden="true"
                className="overflow-visible"
            >
                <path
                    d={path}
                    strokeLinecap="round"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinejoin="round"
                />
            </svg>
            <span className="text-xs tabular-nums">
                {change === null ? "—" : exchangeChange(change)}
            </span>
        </span>
    );
}

/** The most traded pair as a trade: the dearer side's amount against one of the cheaper. */
export function ExchangePair({
    row,
    game,
}: {
    row: Pick<MarketExchangeRow, "itemId" | "name" | "pair">;
    game: Game;
}) {
    if (!row.pair) return <span className="text-muted-foreground">—</span>;
    const { quoteId, name, rate } = row.pair;
    const side = (itemId: string, label: string, amount: number) => (
        <span className="inline-flex items-center gap-1">
            {number(amount)}
            <ExchangeItemName
                itemId={itemId}
                name={label}
                game={game}
                iconOnly
                artClassName="size-5 rounded-none border-0 bg-transparent p-0"
            />
        </span>
    );
    return (
        <span
            className="inline-flex items-center gap-1 whitespace-nowrap"
            title={`${number(rate, quoteId === DIVINE ? "divine" : undefined)} ${name} per ${row.name}`}
        >
            {rate >= 1 ? side(quoteId, name, rate) : side(quoteId, name, 1)}
            <span aria-hidden="true" className="text-muted-foreground">
                ⇄
            </span>
            <span className="sr-only">for</span>
            {rate >= 1 ? side(row.itemId, row.name, 1) : side(row.itemId, row.name, 1 / rate)}
        </span>
    );
}
