import { type ExchangeSnapshot, listingCurrencyId, quoteExchangeWindow } from "@poe-tools/market";
import { z } from "zod";
import { MARKET_PRICE_CURRENCIES } from "~/lib/market-price-currencies";

const currencies = MARKET_PRICE_CURRENCIES.poe2;
const orb = z.enum(currencies);
export const orbRatesSchema = z.object({
    hour: z.number().int(),
    rates: z
        .array(z.object({ from: orb, to: orb, rate: z.number().positive() }))
        .describe(
            "Each rate is the quantity of `to` received per unit of `from` in direct trades this hour, before buffers. Untraded pairs are omitted.",
        ),
});
export type OrbRates = z.infer<typeof orbRatesSchema>;

const pairs = currencies.flatMap((from) =>
    currencies
        .filter((to) => to !== from)
        .map((to) => ({
            from,
            to,
            itemId: listingCurrencyId(from, "poe2")!,
            quoteId: listingCurrencyId(to, "poe2")!,
        })),
);
export const orbMarketIds = new Set(pairs.map(({ itemId, quoteId }) => `${itemId}|${quoteId}`));

export function poe2OrbRates(
    league: string,
    hour: number,
    snapshots: ExchangeSnapshot[],
): OrbRates {
    const current = snapshots.filter((s) => s.hour === hour && orbMarketIds.has(s.marketId));
    const rates = pairs.flatMap(({ from, to, itemId, quoteId }) => {
        const quote = quoteExchangeWindow(
            current,
            { realm: "poe2", league, itemId, quoteId },
            hour,
        );
        return quote ? [{ from, to, rate: quote.amount }] : [];
    });
    return { hour, rates };
}
