import { Outlet, useLocation, useParams, useSearchParams } from "react-router";
import { MarketCategoryNav, MarketPageContent } from "~/components/market-category-nav";
import { MarketDisplayProvider } from "~/components/market-exchange";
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

export const meta: Route.MetaFunction = () => [{ title: "PoE 2 market · POE.BOATS" }];

export const handle = { section: "Season market", sectionBadge: "PoE 2" } satisfies SiteHandle;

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
            <header>
                <p className="mb-2 text-xs font-medium tracking-widest text-muted-foreground">
                    {rankings ? "PATH OF EXILE 2 · CURRENCY EXCHANGE" : "CURRENCY EXCHANGE DATA"}
                </p>
                <h1 className="font-heading text-3xl font-bold tracking-tight">
                    {rankings ? "Short-term rankings" : "Path of Exile 2 exchange prices"}
                </h1>
                <p className="mt-2 text-muted-foreground">
                    {rankings
                        ? "Compare returns at the same league hour and replay an earlier selection."
                        : "Browse currency exchange items by category, valued in exalted orbs."}
                </p>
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
            <details className="rounded-xl border border-border bg-card p-4 text-sm text-muted-foreground">
                <summary className="cursor-pointer font-medium text-foreground">
                    About exchange prices
                </summary>
                <p className="mt-3 max-w-4xl">
                    Values come from the official currency exchange's hourly trade totals. An item
                    priced in the latest hour uses that hour's volume-weighted rate against exalted
                    orbs, or through divine orbs, chaos orbs or another item when it has no exalted
                    pair. Without a trade in the latest hour, the value is the newest of the last 7
                    days' rates and shows when it last traded. PoE 2 has no public stash data, so
                    only exchange items are listed.
                </p>
            </details>
        </main>
    );
}
