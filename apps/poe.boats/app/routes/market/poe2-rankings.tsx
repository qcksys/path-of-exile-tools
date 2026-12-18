import { ExchangeRankings } from "~/components/exchange-rankings";
import { RouteError } from "~/components/route-error";
import { dbContext } from "~/context";
import type { Route } from "./+types/poe2-rankings";
import { loadRankingPage } from "./ranking-loader.server";

export const meta: Route.MetaFunction = () => [{ title: "Exchange rankings · PoE 2 · POE.BOATS" }];

export function loader({ request, context }: Route.LoaderArgs) {
    return loadRankingPage(context.get(dbContext), request, true);
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
    return <RouteError error={error} />;
}

export default function Rankings({ loaderData }: Route.ComponentProps) {
    return <ExchangeRankings {...loaderData} />;
}
