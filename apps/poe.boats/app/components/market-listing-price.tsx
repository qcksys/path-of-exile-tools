import { CurrencyLabel } from "~/components/currency-label";
import { exchangePrice, useMarketDisplay } from "~/components/market-exchange";
import type { MarketPriceSummary } from "~/db/schema/stash.unique-hourly";
import {
    type MarketListingPrice as ListingPrice,
    marketShownAsk,
} from "~/lib/market-listing-prices";
import { marketNumber as number, marketPriceNumber as price } from "~/lib/market-number";
import { MARKET_PRICE_CURRENCIES, type MarketPriceRates } from "~/lib/market-price-currencies";

type Game = "poe1" | "poe2";

/** A listing currency's ask in the game's exchange unit, when it has a chaos rate. */
export function marketListingValue(price: ListingPrice, rates: MarketPriceRates, game: Game) {
    const perUnit = rates.chaos ?? (MARKET_PRICE_CURRENCIES[game][0] === "chaos" ? 1 : undefined);
    return price.chaos === undefined || !perUnit ? undefined : price.chaos / perUnit;
}

/**
 * A listing currency's ask in the shared value display. Divine equivalents under 0.01 are left
 * out; without an exchange rate, the listed amount alone.
 */
function useShownPrice(listing: ListingPrice, rates: MarketPriceRates, game: Game) {
    const [display] = useMarketDisplay();
    const value = marketListingValue(listing, rates, game);
    if (value === undefined)
        return { amount: listing.ask, currency: listing.currency, equivalent: undefined };
    const shown = exchangePrice(value, rates, display, game);
    const equivalent =
        shown.equivalent?.currency === "divine" && shown.equivalent.amount < 0.01
            ? undefined
            : shown.equivalent;
    return { ...shown, equivalent };
}

function Amount({
    amount,
    currency,
    game,
    iconOnly = false,
}: {
    amount: number;
    currency: string;
    game: Game;
    iconOnly?: boolean;
}) {
    return (
        <>
            {currency === "divine" ? number(amount) : price(amount)}{" "}
            <CurrencyLabel currency={currency} game={game} iconOnly={iconOnly} />
        </>
    );
}

/**
 * The listed amount when the display shows another currency, and the listing count. A price
 * merged across currencies was not listed in one, so it shows the count alone.
 */
function Listed({
    listing,
    shown,
    game,
    merged = false,
}: {
    listing: ListingPrice;
    shown: string;
    game: Game;
    merged?: boolean;
}) {
    return (
        <>
            {merged || shown === listing.currency ? null : (
                <>
                    as {number(listing.ask)}{" "}
                    <CurrencyLabel currency={listing.currency} game={game} iconOnly />
                    {" · "}
                </>
            )}
            {number(listing.count)} listed
        </>
    );
}

/** One listing currency's ask in the shared value display, as an icon-only amount. */
export function MarketListingPrice({
    price: listing,
    rates,
    game,
}: {
    price: ListingPrice;
    rates: MarketPriceRates;
    game: Game;
}) {
    const shown = useShownPrice(listing, rates, game);
    return <Amount amount={shown.amount} currency={shown.currency} game={game} iconOnly />;
}

function PrimaryPrice({
    listing,
    rates,
    game,
    merged,
}: {
    listing: ListingPrice;
    rates: MarketPriceRates;
    game: Game;
    merged: boolean;
}) {
    const shown = useShownPrice(listing, rates, game);
    return (
        <>
            <p className="font-semibold">
                <Amount amount={shown.amount} currency={shown.currency} game={game} />
                {shown.equivalent ? (
                    <span className="ml-2 text-xs font-normal text-muted-foreground">
                        ≈{" "}
                        <Amount
                            amount={shown.equivalent.amount}
                            currency={shown.equivalent.currency}
                            game={game}
                            iconOnly
                        />
                    </span>
                ) : null}
            </p>
            <p className="text-xs text-muted-foreground">
                <Listed listing={listing} shown={shown.currency} game={game} merged={merged} />
            </p>
        </>
    );
}

function OtherPrice({
    listing,
    rates,
    game,
}: {
    listing: ListingPrice;
    rates: MarketPriceRates;
    game: Game;
}) {
    const shown = useShownPrice(listing, rates, game);
    return (
        <p className="text-xs text-muted-foreground">
            <span className="font-medium text-foreground">
                <Amount amount={shown.amount} currency={shown.currency} game={game} iconOnly />
            </span>{" "}
            <Listed listing={listing} shown={shown.currency} game={game} />
        </p>
    );
}

/**
 * A market's spike-protected lowest ask in the shared value display (`marketShownAsk`), with
 * each listing currency's own ask, cheapest first, folded behind "+N more" or, for an ask merged
 * across currencies, "N currencies".
 */
export function MarketListingPrices({
    prices,
    game,
    chaosRates,
    rates,
}: {
    prices: Record<string, MarketPriceSummary> | null;
    game: Game;
    chaosRates: Record<string, number>;
    rates: MarketPriceRates;
}) {
    const shown = marketShownAsk(prices, chaosRates);
    if (!shown) return "Unpriced";
    const { price: primary, listed, merged } = shown;
    const others = merged ? listed : listed.filter((listing) => listing !== primary);
    return (
        <>
            <PrimaryPrice listing={primary} rates={rates} game={game} merged={merged} />
            {others.length ? (
                <details className="mt-1">
                    <summary className="cursor-pointer text-xs text-muted-foreground">
                        {merged ? `${others.length} currencies` : `+${others.length} more`}
                    </summary>
                    <div className="mt-1 space-y-0.5">
                        {others.map((listing) => (
                            <OtherPrice
                                key={listing.currency}
                                listing={listing}
                                rates={rates}
                                game={game}
                            />
                        ))}
                    </div>
                </details>
            ) : null}
        </>
    );
}
