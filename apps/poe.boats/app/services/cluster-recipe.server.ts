import { exchangeCurrencyId } from "@poe-tools/market";
import {
    CLUSTER_RECIPE_SIZES,
    clusterRecipeBand,
    clusterRecipeMarketValue,
} from "~/data/cluster-jewel-recipe";
import type { TDatabase } from "~/db/client";
import { findJewelListings, recipeMarketKey } from "~/db/queries/crafting-recipes.queries";
import { getMarketExchangeLeagues, getMarketExchangePrices } from "~/db/queries/market.queries";
import { MARKET_IQR_MIN_COUNT } from "~/lib/market-exchange";
import type { ClusterRecipeSnapshot } from "~/schemas/arbitrage";
import type { JewelPricing } from "~/services/arbitrage.server";
import { traceSpan } from "~/services/tracing.server";

const DIVINE = exchangeCurrencyId("divine")!;

/**
 * Every 5-for-1 Cluster Jewel outcome at `itemLevel` priced from the league's lowest captured
 * merchant-tab ask in chaos, and, where more than MARKET_IQR_MIN_COUNT listings give an
 * interquartile range, the lower quartile of its asks as the price inputs can be bought in volume
 * at. Leagues are the PoE 1 PC exchange's, as on the arbitrage page; without one, the league that
 * traded most recently.
 */
export function loadClusterRecipeMarket(
    db: TDatabase,
    requestedLeague: string | null,
    itemLevel: number,
    shared?: JewelPricing,
) {
    return traceSpan("arbitrage.cluster_recipes", () =>
        readClusterRecipeMarket(db, requestedLeague, itemLevel, shared),
    );
}

async function readClusterRecipeMarket(
    db: TDatabase,
    requestedLeague: string | null,
    itemLevel: number,
    shared?: JewelPricing,
) {
    const leagues = shared?.leagues ?? (await getMarketExchangeLeagues(db, "pc"));
    const league = requestedLeague ?? leagues[0] ?? "";
    if (!leagues.includes(league))
        return {
            leagues,
            league: "",
            itemLevel,
            snapshot: null,
            error: leagues.length
                ? "This league is not available. Choose a listed league."
                : "No league has captured exchange prices yet. Please retry shortly.",
        };

    const band = clusterRecipeBand(itemLevel);
    const markets = CLUSTER_RECIPE_SIZES.flatMap(({ outcomes }) =>
        outcomes.map((outcome) => ({
            id: outcome.id,
            market: { itemKey: outcome.baseType, base: clusterRecipeMarketValue(outcome, band) },
        })),
    );
    const recipeMarkets = markets.map(({ market }) => market);
    const [{ listings, quartiles }, divine] = await Promise.all([
        findJewelListings(db, league, recipeMarkets),
        shared
            ? shared.divine
            : getMarketExchangePrices(db, {
                  realm: "pc",
                  league,
                  itemIds: [DIVINE],
                  quoteId: exchangeCurrencyId("chaos")!,
              }).then((result) => result.prices.get(DIVINE)?.price),
    ]);
    const quotes: ClusterRecipeSnapshot["quotes"] = {};
    let latestHour = 0;
    for (const { id, market } of markets) {
        const listing = listings.get(recipeMarketKey(market));
        if (!listing) continue;
        const quartile = quartiles.get(recipeMarketKey(market));
        quotes[id] = {
            value: listing.unitPrice,
            listingCount: listing.listingCount,
            ...(quartile &&
                quartile.listingCount > MARKET_IQR_MIN_COUNT && { input: quartile.unitPrice }),
        };
        latestHour = Math.max(latestHour, listing.hour);
    }
    const snapshot: ClusterRecipeSnapshot = {
        league,
        band,
        fetchedAt: latestHour ? new Date(latestHour * 1000).toISOString() : null,
        ...(divine && divine > 0 && { divine }),
        quotes,
    };
    const error = latestHour
        ? null
        : "No Cluster Jewel asks were captured in this league within the last 24 hours.";
    return { leagues, league, itemLevel, snapshot, error };
}

export type ClusterRecipeMarketData = Awaited<ReturnType<typeof loadClusterRecipeMarket>>;
