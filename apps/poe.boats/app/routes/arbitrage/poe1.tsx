import { ArbitragePage } from "~/components/arbitrage/arbitrage-page";
import { dbContext } from "~/context";
import { withLeaguePreference } from "~/lib/market-league";
import type { SiteHandle } from "~/routes/layouts/site";
import { ClusterRecipeItemLevelSchema } from "~/schemas/arbitrage";
import { loadArbitrageMarket } from "~/services/arbitrage.server";
import { loadClusterRecipeMarket } from "~/services/cluster-recipe.server";
import { loadForbiddenIdentifyMarket } from "~/services/forbidden-identify.server";
import type { Route } from "./+types/poe1";

export { shouldRevalidateArbitrage as shouldRevalidate } from "~/lib/arbitrage-volume-filters";

export const handle = { section: "PoE 1" } satisfies SiteHandle;

export function meta() {
    return [{ title: "PoE 1 Vendor Recipe Arbitrage | POE.BOATS" }];
}

export async function loader({ request, context }: Route.LoaderArgs) {
    const params = new URL(request.url).searchParams;
    const db = context.get(dbContext);
    const itemLevel = ClusterRecipeItemLevelSchema.catch(84).parse(params.get("clusterIlvl") ?? 84);
    const tab = params.get("tab");
    const market = await withLeaguePreference(
        request,
        "pc",
        (league) =>
            loadArbitrageMarket(db, "1", league || null, tab === "clusters" || tab === "forbidden"),
        (data, league) => data.leagues.includes(league),
    );
    const league = market.league;
    return {
        market,
        clusterRecipe:
            tab === "clusters"
                ? await loadClusterRecipeMarket(db, league, itemLevel, market)
                : undefined,
        forbiddenIdentify:
            tab === "forbidden" ? await loadForbiddenIdentifyMarket(db, league, market) : undefined,
    };
}

export default function Poe1Arbitrage({ loaderData }: Route.ComponentProps) {
    return (
        <ArbitragePage
            data={loaderData.market}
            clusterRecipe={loaderData.clusterRecipe}
            forbiddenIdentify={loaderData.forbiddenIdentify}
        />
    );
}
