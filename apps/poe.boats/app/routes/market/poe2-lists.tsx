import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { RouteError } from "~/components/route-error";
import { WatchListPage } from "~/components/watch-list-page";
import { poe2MarketExchangeLink, poe2MarketFiltersSchema } from "~/schemas/market";
import type { Route } from "./+types/poe2-lists";

export const meta: Route.MetaFunction = () => [{ title: "My lists · PoE 2 market · POE.BOATS" }];

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
    return <RouteError error={error} />;
}

const scopeSchema = poe2MarketFiltersSchema.pick({ league: true, days: true });

/** The PoE 2 watch lists, priced in the browser through get_watch_list_prices. */
export default function Poe2MarketLists() {
    const [searchParams] = useSearchParams();
    const parsed = scopeSchema.safeParse(Object.fromEntries(searchParams));
    const { league, days } = parsed.success ? parsed.data : scopeSchema.parse({});
    const exchangeLink = useCallback(
        (season: string, itemId: string) =>
            poe2MarketExchangeLink({ league: season, days, q: "", category: "all" }, itemId),
        [days],
    );
    return (
        <WatchListPage
            scope={{ game: "poe2", realm: "poe2", league, days, currency: "exalted" }}
            exchangeLink={exchangeLink}
        />
    );
}
