import { Outlet, useLocation, useParams, useSearchParams } from "react-router";
import { MarketCategoryNav, MarketPageContent } from "~/components/market-category-nav";
import { ExchangePricingNote, MarketDisplayProvider } from "~/components/market-exchange";
import { WatchListsProvider } from "~/context/watch-lists";
import { usePendingSearchParams } from "~/hooks/use-pending-search-params";
import { POE2_EXCHANGE_CATEGORIES, type Poe2ExchangeCategory } from "~/lib/market-categories";
import type { SiteHandle } from "~/routes/layouts/site";
import {
    POE2_MARKET_DEFAULT_CATEGORY,
    poe2MarketFiltersSchema,
    poe2MarketLink,
    poe2WatchListsLink,
} from "~/schemas/market";
import type { Route } from "./+types/market-poe2";

export const meta: Route.MetaFunction = () => [{ title: "Market · POE.BOATS" }];

export const handle = { section: "Market", sectionBadge: "PoE 2" } satisfies SiteHandle;

export default function Poe2Market() {
    const [searchParams] = useSearchParams();
    const pending = usePendingSearchParams();
    const { category } = useParams();
    const { pathname } = useLocation();
    const rankings = pathname === "/2/market/rankings";
    const parsed = poe2MarketFiltersSchema.safeParse({
        ...Object.fromEntries(pending ?? searchParams),
        ...(category ? { category } : {}),
    });
    const filters = parsed.success ? parsed.data : poe2MarketFiltersSchema.parse({});
    const current = filters.category === "all" ? POE2_MARKET_DEFAULT_CATEGORY : filters.category;
    return (
        <main className="container mx-auto flex-1 space-y-6 px-4 py-8">
            <header className="flex items-baseline gap-3">
                <h1 className="font-heading text-3xl font-bold tracking-tight">
                    {rankings ? "Short-term rankings" : "Market"}
                </h1>
                <span className="text-sm font-medium text-muted-foreground">Path of Exile 2</span>
            </header>
            <WatchListsProvider>
                <div className="grid items-start gap-6 lg:grid-cols-[13rem_minmax(0,1fr)]">
                    <MarketCategoryNav
                        categories={POE2_EXCHANGE_CATEGORIES}
                        current={current}
                        link={(category: Poe2ExchangeCategory) =>
                            poe2MarketLink({ ...filters, category })
                        }
                        game="poe2"
                        myLists={{
                            to: poe2WatchListsLink(filters),
                            current: pathname === "/2/market/lists",
                        }}
                    />
                    <MarketPageContent prefix="/2/market">
                        <MarketDisplayProvider>
                            <Outlet />
                        </MarketDisplayProvider>
                    </MarketPageContent>
                </div>
            </WatchListsProvider>
            {!rankings && (
                <details className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
                    <summary className="cursor-pointer font-medium text-foreground">
                        About exchange prices
                    </summary>
                    <ExchangePricingNote game="poe2" />
                </details>
            )}
        </main>
    );
}
