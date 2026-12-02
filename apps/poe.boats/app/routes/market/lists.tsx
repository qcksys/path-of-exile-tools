import { useCallback } from "react";
import { useSearchParams } from "react-router";
import { RouteError } from "~/components/route-error";
import { WatchListPage } from "~/components/watch-list-page";
import { marketExchangeLink, marketFiltersSchema } from "~/schemas/market";
import type { Route } from "./+types/lists";

export const meta: Route.MetaFunction = () => [{ title: "My lists · Season market · POE.BOATS" }];

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
    return <RouteError error={error} />;
}

const scopeSchema = marketFiltersSchema.pick({
    realm: true,
    league: true,
    days: true,
    currency: true,
});

/** The PoE 1 watch lists, priced in the browser through get_watch_list_prices. */
export default function MarketLists() {
    const [searchParams] = useSearchParams();
    const parsed = scopeSchema.safeParse(Object.fromEntries(searchParams));
    const filters = parsed.success ? parsed.data : scopeSchema.parse({});
    // PoE 2 lists have their own page.
    const scope = { ...filters, realm: filters.realm === "poe2" ? ("pc" as const) : filters.realm };
    const exchangeLink = useCallback(
        (league: string, itemId: string) =>
            marketExchangeLink(
                marketFiltersSchema.parse({ ...scope, league, category: "currency" }),
                itemId,
            ),
        [scope],
    );
    return <WatchListPage scope={{ game: "poe1", ...scope }} exchangeLink={exchangeLink} />;
}
