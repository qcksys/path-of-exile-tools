import { ArbitragePage } from "~/components/arbitrage/arbitrage-page";
import { dbContext } from "~/context";
import { exchangeRouteOptions } from "~/lib/exchange-routes";
import { withLeaguePreference } from "~/lib/market-league";
import type { SiteHandle } from "~/routes/layouts/site";
import { loadArbitrageMarket, loadExchangeRoutes } from "~/services/arbitrage.server";
import type { Route } from "./+types/poe2";

export { shouldRevalidateArbitrage as shouldRevalidate } from "~/lib/arbitrage-volume-filters";

export const handle = { section: "PoE 2" } satisfies SiteHandle;

export function meta() {
    return [{ title: "PoE 2 Currency Exchange & Reforging Arbitrage | POE.BOATS" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
    const db = context.get(dbContext);
    const params = new URL(request.url).searchParams;
    const market = await withLeaguePreference(
        request,
        "poe2",
        (league) => loadArbitrageMarket(db, "2", league || null),
        (data, league) => data.leagues.includes(league),
    );
    if (params.get("tab") !== "exchange") return { market, exchange: null };
    const parsed = exchangeRouteOptions.safeParse(Object.fromEntries(params));
    const options = {
        ...(parsed.data ?? exchangeRouteOptions.parse({})),
        league: params.get("league") || market.league,
    };
    const result = await loadExchangeRoutes(db, options, market.leagues);
    return { market, exchange: { options, result, invalid: !parsed.success } };
}

export default function Poe2Arbitrage({ loaderData }: Route.ComponentProps) {
    return (
        <ArbitragePage
            key={`2:${loaderData.market.league}`}
            data={loaderData.market}
            exchange={loaderData.exchange}
        />
    );
}
