import type { ReactElement } from "react";
import { ItemName } from "~/components/item-art";
import { ItemTooltip } from "~/components/item-tooltip";
import { corruptionStatRange } from "~/lib/crafting-corruption";
import type { CraftingEngine } from "~/lib/crafting-engine";
import { cleanModText, rolledModText } from "~/lib/crafting-text";
import type { CraftingItem } from "~/schemas/crafting";

type Snapshot = { engine: CraftingEngine; item: CraftingItem };

function SnapshotDetails({ engine, item }: Snapshot) {
    return (
        <>
            <p>
                Item level {item.level}
                {item.destroyed && " · Destroyed"}
            </p>
            {!item.unidentified &&
                [...(item.enchantments ?? []), ...item.implicits, ...item.mods].map(
                    (roll, index) => {
                        const mod = engine.mod(roll.id);
                        if (mod.domain === "veiled")
                            return (
                                <p key={`${roll.id}:${index}`}>Unrevealed {mod.generation_type}</p>
                            );
                        const ranges = mod.stats.flatMap((_, slot) => {
                            const { min, max } = corruptionStatRange(
                                engine.catalog,
                                item,
                                roll.id,
                                slot,
                            );
                            return min === max ? [] : [`${roll.values[slot]} (${min}–${max})`];
                        });
                        return (
                            <p key={`${roll.id}:${index}`} className="text-[var(--item-mod)]">
                                {cleanModText(
                                    rolledModText(engine.catalog, roll, item) ??
                                        mod.text ??
                                        mod.name,
                                )}
                                {ranges.length > 0 && (
                                    <span className="block text-xs text-muted-foreground">
                                        Rolls: {ranges.join(", ")}
                                    </span>
                                )}
                            </p>
                        );
                    },
                )}
        </>
    );
}

export function CraftingItemTooltip({
    engine,
    item,
    children,
}: Snapshot & { children: ReactElement }) {
    return (
        <ItemTooltip
            game={engine.catalog.game}
            item={{
                name: engine.base(item).name,
                itemId: item.baseId,
                frameType: { normal: 0, magic: 1, rare: 2 }[item.rarity],
                identified: !item.unidentified,
                corrupted: item.corrupted,
                details: <SnapshotDetails engine={engine} item={item} />,
            }}
        >
            {children}
        </ItemTooltip>
    );
}

export function CraftingItemName({ engine, item, name }: Snapshot & { name?: string }) {
    return (
        <CraftingItemTooltip engine={engine} item={item}>
            <span className="inline-flex">
                <ItemName
                    id={item.baseId}
                    game={engine.catalog.game}
                    name={name ?? engine.base(item).name}
                />
            </span>
        </CraftingItemTooltip>
    );
}
