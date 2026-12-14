import { ChevronRight } from "lucide-react";
import { Link } from "react-router";
import type { SiteHandle } from "~/routes/layouts/site";

export const handle = { section: "Game Data", sectionBadge: "PoE 2" } satisfies SiteHandle;
export function meta() {
    return [{ title: "PoE 2 Game Data · POE.BOATS" }];
}

export default function GameData() {
    return (
        <main className="container mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-8">
            <h1 className="font-heading text-3xl font-bold">Game Data</h1>
            <nav aria-label="Game Data">
                <Link
                    to="/2/game-data/tamed-beasts"
                    className="flex items-center justify-between gap-4 rounded-lg border bg-card p-5 hover:bg-muted"
                >
                    <span>
                        <span className="block font-heading text-xl font-semibold">
                            Tamed Beast companions
                        </span>
                        <span className="text-sm text-muted-foreground">
                            Base Spirit reservation by beast type
                        </span>
                    </span>
                    <ChevronRight aria-hidden="true" className="size-5 shrink-0" />
                </Link>
            </nav>
        </main>
    );
}
