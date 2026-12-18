import { ChartNoAxesCombined, LoaderCircleIcon, Star } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Link, useLocation, useNavigation } from "react-router";
import { ItemArt } from "~/components/item-art";
import { Button } from "~/components/ui/button";
import { useItemPresentations } from "~/hooks/use-item-presentations";
import { findItemPresentation } from "~/lib/item-presentation";
import { cn } from "~/lib/utils";

type CategoryDefinition = { label: string; group: string | null; icon: string };

/** A category's item art, or an empty slot of the same size until the art catalog loads. */
function CategoryIcon({ art }: { art: string | undefined }) {
    return art ? (
        <ItemArt src={art} name="" className="size-6 border-0 bg-transparent p-0" decorative />
    ) : (
        <span aria-hidden="true" className="size-6 shrink-0" />
    );
}

/** The path a navigation in progress is loading, if any. */
function usePendingPath() {
    const navigation = useNavigation();
    return navigation.state === "loading" ? navigation.location.pathname : undefined;
}

/**
 * A market's category links with their icons, grouped, collapsing behind a toggle on small
 * screens. The link being loaded is highlighted with a spinner until its page arrives.
 */
export function MarketCategoryNav<Category extends string>({
    categories,
    current,
    link,
    game,
    myLists,
}: {
    categories: Record<Category, CategoryDefinition>;
    current: Category;
    link: (category: Category) => string;
    game: "poe1" | "poe2";
    /** The watch lists page, listed above the categories; `current` when it is open. */
    myLists?: { to: string; current: boolean };
}) {
    const [open, setOpen] = useState(false);
    const pendingPath = usePendingPath();
    const { pathname, search } = useLocation();
    const rankingPath = `/${game === "poe2" ? "2" : "1"}/market/rankings`;
    const rankings = pathname === rankingPath;
    const scope = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(search))
        if (key === "realm" || key === "league") scope.set(key, value);
    const items = useItemPresentations(game);
    const art = (name: string) => findItemPresentation(items, undefined, name)?.art;
    const entries = Object.entries(categories) as [Category, CategoryDefinition][];
    const groups = [...new Set(entries.flatMap(([, category]) => category.group ?? []))];
    const listsPending =
        myLists !== undefined && !myLists.current && myLists.to.split("?")[0] === pendingPath;
    const pending = entries.find(
        ([id]) =>
            (id !== current || myLists?.current || rankings) &&
            link(id).split("?")[0] === pendingPath,
    )?.[0];
    const selected =
        listsPending || pendingPath === rankingPath
            ? undefined
            : (pending ?? (myLists?.current || rankings ? undefined : current));
    const linkClass = (active: boolean) =>
        cn(
            "flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors",
            active
                ? "bg-primary/10 font-medium text-primary"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
        );
    return (
        <nav aria-label="Market categories" className="rounded-xl border border-border bg-card p-3">
            <Button
                type="button"
                variant="ghost"
                className="w-full justify-between lg:hidden"
                aria-expanded={open}
                aria-controls="market-category-links"
                onClick={() => setOpen(!open)}
            >
                Categories:{" "}
                {selected
                    ? categories[selected].label
                    : rankings || pendingPath === rankingPath
                      ? "Rankings"
                      : "My lists"}
                <span aria-hidden="true">{open ? "−" : "+"}</span>
            </Button>
            <div id="market-category-links" className={open ? "block" : "hidden lg:block"}>
                <Link
                    to={{ pathname: rankingPath, search: scope.toString() }}
                    className={linkClass(rankings || pendingPath === rankingPath)}
                    aria-current={rankings ? "page" : undefined}
                    onClick={() => setOpen(false)}
                >
                    <ChartNoAxesCombined aria-hidden className="size-6 p-0.5" />
                    <span>Rankings</span>
                    {pendingPath === rankingPath && (
                        <LoaderCircleIcon className="size-4 animate-spin" aria-label="Loading" />
                    )}
                </Link>
                {myLists ? (
                    <Link
                        to={myLists.to}
                        aria-current={myLists.current ? "page" : undefined}
                        aria-busy={listsPending || undefined}
                        onClick={() => setOpen(false)}
                        className={cn(
                            linkClass(listsPending || (myLists.current && !pending)),
                            "mt-2 lg:mt-0",
                        )}
                    >
                        <Star aria-hidden className="size-6 fill-amber-400 p-0.5 text-amber-500" />
                        <span className="min-w-0 flex-1">My lists</span>
                        {listsPending ? (
                            <LoaderCircleIcon
                                className="size-4 shrink-0 animate-spin"
                                aria-label="Loading"
                            />
                        ) : null}
                    </Link>
                ) : null}
                <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3 lg:grid-cols-1">
                    {groups.map((group) => (
                        <div key={group} className="mt-4">
                            <h2 className="px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                                {group}
                            </h2>
                            {entries
                                .filter(([, category]) => category.group === group)
                                .map(([id, category]) => (
                                    <Link
                                        key={id}
                                        to={link(id)}
                                        aria-current={current === id ? "page" : undefined}
                                        aria-busy={pending === id || undefined}
                                        onClick={() => setOpen(false)}
                                        className={linkClass(selected === id)}
                                    >
                                        <CategoryIcon art={art(category.icon)} />
                                        <span className="min-w-0 flex-1">{category.label}</span>
                                        {pending === id ? (
                                            <LoaderCircleIcon
                                                className="size-4 shrink-0 animate-spin"
                                                aria-label="Loading"
                                            />
                                        ) : null}
                                    </Link>
                                ))}
                        </div>
                    ))}
                </div>
            </div>
        </nav>
    );
}

/**
 * A market page's content, marked busy while another market page loads. Everything but the
 * filter form dims, and every control stays usable, so a filter changed while an earlier change
 * loads replaces that navigation.
 */
export function MarketPageContent({ prefix, children }: { prefix: string; children: ReactNode }) {
    const pendingPath = usePendingPath();
    const loading = pendingPath?.startsWith(prefix) ?? false;
    return (
        <div
            aria-busy={loading || undefined}
            className={cn(
                "relative min-w-0 space-y-5 *:transition-opacity",
                loading && "[&>:not(form,[aria-hidden])]:opacity-50",
            )}
        >
            <div
                aria-hidden="true"
                data-loading={loading || undefined}
                className="absolute inset-x-0 -top-3 h-0.5 rounded-full bg-primary opacity-0 transition-opacity data-loading:animate-pulse data-loading:opacity-100"
            />
            {children}
        </div>
    );
}
