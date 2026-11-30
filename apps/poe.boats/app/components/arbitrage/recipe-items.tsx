import { Link } from "react-router";
import { ItemName } from "~/components/item-art";
import { ItemTooltip } from "~/components/item-tooltip";
import type { MarketSnapshot, VendorRecipe } from "~/schemas/arbitrage";

export function RecipeItems({
    recipe,
    artName,
    source,
    conditions,
    markets,
}: {
    recipe: Pick<VendorRecipe, "input" | "output" | "game">;
    artName?: string;
    source?: string;
    conditions?: string;
    /** Market pages by recipe item ID; an item with one links there instead of to `source`. */
    markets?: MarketSnapshot["markets"];
}) {
    const game = recipe.game === "2" ? "poe2" : "poe1";
    function ingredient(item: VendorRecipe["input"]) {
        const content = (
            <>
                {item.quantity} ×{" "}
                <ItemName id={item.id} name={item.name} artName={artName} game={game} />
            </>
        );
        const market = markets?.[item.id];
        const linkClass = "inline-flex items-center gap-1 font-medium underline underline-offset-4";
        return (
            <ItemTooltip
                game={game}
                item={{
                    name: item.name,
                    itemId: item.id,
                    details: conditions && <p>{conditions}</p>,
                }}
            >
                {market ? (
                    <Link
                        className={linkClass}
                        to={market}
                        aria-label={`${item.quantity} × ${item.name} market`}
                    >
                        {content}
                    </Link>
                ) : source ? (
                    <a
                        className={linkClass}
                        href={source}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={
                            item === recipe.input
                                ? `${item.quantity} × ${item.name} → ${recipe.output.quantity} × ${recipe.output.name}`
                                : undefined
                        }
                    >
                        {content}
                    </a>
                ) : (
                    <span className="inline-flex items-center gap-1">{content}</span>
                )}
            </ItemTooltip>
        );
    }
    return (
        <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-2">
            {ingredient(recipe.input)}
            <span>{" → "}</span>
            {ingredient(recipe.output)}
        </span>
    );
}
