import { exchangeCurrencyId } from "@poe-tools/market";
import type { TDatabase } from "~/db/client";
import {
    findJewelListings,
    type RecipeMarket,
    recipeMarketKey,
} from "~/db/queries/crafting-recipes.queries";
import { getMarketExchangeLeagues, getMarketExchangePrices } from "~/db/queries/market.queries";
import { FORBIDDEN_IDENTIFY_NOTABLES, forbiddenIdentifyMarket } from "~/lib/forbidden-identify";
import { MARKET_IQR_MIN_COUNT } from "~/lib/market-exchange";
import {
    type ForbiddenIdentifySnapshot,
    ForbiddenJewelLevelSchema,
    type ForbiddenJewelName,
    ForbiddenJewelNameSchema,
} from "~/schemas/arbitrage";
import type { JewelPricing } from "~/services/arbitrage.server";
import { traceSpan } from "~/services/tracing.server";

const DIVINE = exchangeCurrencyId("divine")!;

function recipeMarket(
    jewel: ForbiddenJewelName,
    market: Parameters<typeof forbiddenIdentifyMarket>[1],
): RecipeMarket {
    const { itemKey, signatureKind, signatureValue, identified, corrupted } =
        forbiddenIdentifyMarket(jewel, market);
    return {
        itemKey,
        signature: { kind: signatureKind, value: signatureValue, identified, corrupted },
    };
}

/**
 * Every unidentified Forbidden Flame and Flesh market and every notable they can allocate, priced
 * from the league's lowest captured merchant-tab ask in chaos; unidentified markets with more than
 * MARKET_IQR_MIN_COUNT listings also carry the lower quartile of their asks as the price they can
 * be bought in volume at. Leagues are the PoE 1 PC exchange's, as on the arbitrage page; without
 * one, the league that traded most recently.
 */
export function loadForbiddenIdentifyMarket(
    db: TDatabase,
    requestedLeague: string | null,
    shared?: JewelPricing,
) {
    return traceSpan("arbitrage.forbidden_identify", () =>
        readForbiddenIdentifyMarket(db, requestedLeague, shared),
    );
}

async function readForbiddenIdentifyMarket(
    db: TDatabase,
    requestedLeague: string | null,
    shared?: JewelPricing,
) {
    const leagues = shared?.leagues ?? (await getMarketExchangeLeagues(db, "pc"));
    const league = requestedLeague ?? leagues[0] ?? "";
    if (!leagues.includes(league))
        return {
            leagues,
            league: "",
            snapshot: null,
            error: leagues.length
                ? "This league is not available. Choose a listed league."
                : "No league has captured exchange prices yet. Please retry shortly.",
        };

    const unidentified = ForbiddenJewelNameSchema.options.flatMap((jewel) =>
        ForbiddenJewelLevelSchema.options.map((level) => ({
            jewel,
            level,
            market: recipeMarket(jewel, { level }),
        })),
    );
    const identified = ForbiddenJewelNameSchema.options.flatMap((jewel) =>
        FORBIDDEN_IDENTIFY_NOTABLES.map((notable) => ({
            jewel,
            notable,
            market: recipeMarket(jewel, { notable }),
        })),
    );
    const [{ listings, quartiles }, divine] = await Promise.all([
        findJewelListings(
            db,
            league,
            [...unidentified, ...identified].map(({ market }) => market),
            unidentified.map(({ market }) => market),
        ),
        shared
            ? shared.divine
            : getMarketExchangePrices(db, {
                  realm: "pc",
                  league,
                  itemIds: [DIVINE],
                  quoteId: exchangeCurrencyId("chaos")!,
              }).then((result) => result.prices.get(DIVINE)?.price),
    ]);
    const jewels: ForbiddenIdentifySnapshot["jewels"] = {
        "Forbidden Flame": { unidentified: {}, identified: {} },
        "Forbidden Flesh": { unidentified: {}, identified: {} },
    };
    let latestHour = 0;
    for (const { jewel, level, market } of unidentified) {
        const listing = listings.get(recipeMarketKey(market));
        if (!listing) continue;
        const quartile = quartiles.get(recipeMarketKey(market));
        jewels[jewel].unidentified[level] = {
            value: listing.unitPrice,
            listingCount: listing.listingCount,
            ...(quartile &&
                quartile.listingCount > MARKET_IQR_MIN_COUNT && { input: quartile.unitPrice }),
        };
        latestHour = Math.max(latestHour, listing.hour);
    }
    for (const { jewel, notable, market } of identified) {
        const listing = listings.get(recipeMarketKey(market));
        if (!listing) continue;
        jewels[jewel].identified[notable] = {
            value: listing.unitPrice,
            listingCount: listing.listingCount,
        };
        latestHour = Math.max(latestHour, listing.hour);
    }
    const snapshot: ForbiddenIdentifySnapshot = {
        league,
        fetchedAt: latestHour ? new Date(latestHour * 1000).toISOString() : null,
        ...(divine && divine > 0 && { divine }),
        jewels,
    };
    const error = latestHour
        ? null
        : "No Forbidden jewel asks were captured in this league within the last 24 hours.";
    return { leagues, league, snapshot, error };
}

export type ForbiddenIdentifyMarketData = Awaited<ReturnType<typeof loadForbiddenIdentifyMarket>>;
