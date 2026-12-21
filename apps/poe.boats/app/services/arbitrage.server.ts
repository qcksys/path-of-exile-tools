import { exchangeCurrencyId, marketObservationRange } from "@poe-tools/market";
import { getVendorRecipes } from "~/data/vendor-recipes";
import type { TDatabase } from "~/db/client";
import {
    exchangeSnapshotGroups,
    expandExchangeHours,
} from "~/db/queries/exchange-snapshots.queries";
import { getMarketExchangeLeagues, getMarketExchangePrices } from "~/db/queries/market.queries";
import { type ExchangeRouteOptions, findExchangeRoutes } from "~/lib/exchange-routes";
import { marketExchangeItem, marketExchangeItemId } from "~/lib/market-exchange.server";
import { orbMarketIds, poe2OrbRates } from "~/lib/poe2-orb-rates";
import {
    type ArbitrageGame,
    MARKET_CURRENCIES,
    type MarketSnapshot,
    type RecipeCategory,
} from "~/schemas/arbitrage";
import {
    marketExchangeLink,
    marketFiltersSchema,
    poe2MarketExchangeLink,
    poe2MarketFiltersSchema,
} from "~/schemas/market";
import { traceSpan } from "~/services/tracing.server";

const REALMS = { "1": "pc", "2": "poe2" } as const;
const GAMES = { "1": "poe1", "2": "poe2" } as const;

/** An exchange item's page in the season market, whose list goes back to the item's category. */
function exchangeMarketLink(game: ArbitrageGame, league: string, itemId: string) {
    const category = marketExchangeItem(REALMS[game], itemId)?.category;
    if (game === "2")
        return poe2MarketExchangeLink(
            poe2MarketFiltersSchema.parse({
                league,
                category: poe2MarketFiltersSchema.shape.category.catch("all").parse(category),
            }),
            itemId,
        );
    return marketExchangeLink(
        marketFiltersSchema.parse({
            league,
            currency: "chaos",
            category: marketFiltersSchema.shape.category.catch("all").parse(category),
        }),
        itemId,
    );
}

/**
 * The game's vendor recipes priced from its PC currency exchange over the last 24 completed hours,
 * recent hours weighted more, with each item's latest-hour price beside it, in chaos for PoE 1 and
 * exalted for PoE 2, and each recipe item's exchange page in the season market.
 */
export function loadArbitrageMarket(
    db: TDatabase,
    game: ArbitrageGame,
    requestedLeague: string | null,
    includeDivine = false,
) {
    return traceSpan("arbitrage.vendor_recipes", (span) => {
        span.setAttributes({ "arbitrage.game": game });
        return readArbitrageMarket(db, game, requestedLeague, includeDivine);
    });
}

async function readArbitrageMarket(
    db: TDatabase,
    game: ArbitrageGame,
    requestedLeague: string | null,
    includeDivine: boolean,
) {
    const recipes = getVendorRecipes(game);
    const realm = REALMS[game];
    const leagues = await getMarketExchangeLeagues(db, realm);
    const league = requestedLeague ?? leagues[0] ?? "";
    if (!leagues.includes(league))
        return {
            game,
            leagues,
            league: "",
            recipes,
            snapshot: null,
            error: leagues.length
                ? "This league is not available. Choose a listed league."
                : "No league has captured exchange prices yet. Please retry shortly.",
        };

    const items = new Map<string, string>();
    for (const recipe of recipes)
        for (const item of [recipe.input, recipe.output]) {
            const itemId = marketExchangeItemId(GAMES[game], item.name);
            if (itemId) items.set(item.id, itemId);
        }
    const itemIds = new Set(items.values());
    const divine = exchangeCurrencyId("divine")!;
    if (includeDivine) itemIds.add(divine);
    const { latestHour, prices } = await getMarketExchangePrices(db, {
        realm,
        league,
        itemIds: [...itemIds],
        includeVolume: true,
        // Recipes are costed in the currency their inputs are bought with.
        quoteId: exchangeCurrencyId(MARKET_CURRENCIES[game].id)!,
    });
    const quotes: MarketSnapshot["quotes"] = {};
    const markets: NonNullable<MarketSnapshot["markets"]> = {};
    for (const [id, itemId] of items) {
        markets[id] = exchangeMarketLink(game, league, itemId);
        const quote = prices.get(itemId);
        if (quote && Number.isFinite(quote.price) && quote.price > 0)
            quotes[id] = {
                value: quote.price,
                ...(quote.latestPrice && { latestValue: quote.latestPrice }),
                units24h: quote.units24h,
            };
    }
    const unavailableCategories = [...new Set(recipes.map((recipe) => recipe.category))].filter(
        (category: RecipeCategory) =>
            !recipes.some((recipe) => recipe.category === category && quotes[recipe.input.id]),
    );
    const snapshot: MarketSnapshot = {
        game,
        league,
        quotes,
        markets,
        fetchedAt: new Date(latestHour * 1000).toISOString(),
        unavailableCategories: unavailableCategories.sort(),
    };
    const error = Object.keys(quotes).length
        ? null
        : "Market prices are unavailable for this league. Try another league or retry shortly.";
    return {
        game,
        leagues,
        league,
        recipes,
        snapshot,
        error,
        ...(includeDivine && { divine: prices.get(divine)?.price }),
    };
}

export type ArbitrageMarketData = Awaited<ReturnType<typeof loadArbitrageMarket>>;
export type JewelPricing = { leagues: string[]; divine?: number };

export async function loadExchangeRoutes(
    db: TDatabase,
    options: ExchangeRouteOptions,
    available?: string[],
) {
    const leagues = available ?? (await getMarketExchangeLeagues(db, "poe2"));
    const league = options.league || leagues[0] || "";
    const { latestHour } = marketObservationRange();
    if (!league || !leagues.includes(league))
        return {
            league: "",
            latestHour,
            orbRates: { hour: latestHour, rates: [] },
            pairCount: 0,
            total: 0,
            routes: [],
        };
    const scope = { realm: "poe2", league };
    const pairs = await exchangeSnapshotGroups(
        db,
        scope,
        [latestHour - 5 * 3600, latestHour],
        undefined,
        "arbitrage.exchange_routes",
    );
    return {
        league,
        orbRates: poe2OrbRates(
            league,
            latestHour,
            pairs
                .filter(({ marketId }) => orbMarketIds.has(marketId))
                .flatMap(({ marketId, hours }) => expandExchangeHours(scope, marketId, hours)),
        ),
        ...findExchangeRoutes(
            pairs,
            latestHour,
            options,
            (id) => marketExchangeItem("poe2", id)?.name,
        ),
    };
}
