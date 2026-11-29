import { Tooltip } from "@base-ui/react/tooltip";
import {
    createContext,
    type ReactElement,
    type ReactNode,
    useCallback,
    useContext,
    useEffect,
    useId,
    useRef,
    useState,
} from "react";
import { z } from "zod";
import { useItemGame } from "~/context/item-game";
import { gameCatalog } from "~/hooks/use-game-catalog";
import { useItemPresentations } from "~/hooks/use-item-presentations";
import {
    findItemPresentation,
    itemSubtitle,
    marketItemFrame,
    marketSkillDescription,
} from "~/lib/item-presentation";
import {
    uniqueModifierLines,
    uniqueNameKey,
    uniqueRollsSchema,
} from "~/lib/market-unique-modifiers";

const textMap = z.record(z.string(), z.string());
const useItemText = gameCatalog(
    "market-text",
    z.object({
        flavour: textMap,
        skills: textMap,
        uniques: z.record(z.string(), z.string().nullable()),
    }),
    { flavour: {}, skills: {}, uniques: {} },
);
const useMarketUniqueModifiers = gameCatalog(
    "market-unique-mods",
    z.object({ items: z.record(z.string(), z.array(uniqueRollsSchema)) }),
    { items: {} },
);
type Game = "poe1" | "poe2";
export type TooltipItem = {
    name: string | null;
    itemId?: string;
    itemKey?: string;
    baseType?: string;
    frameType?: number;
    signatureKind?: string;
    signatureValue?: string;
    identified?: boolean;
    corrupted?: boolean;
    details?: ReactNode;
    displayName?: string;
    flavour?: string;
};

type ItemCardProps = { item: TooltipItem; game: Game };
type TooltipPayload = ItemCardProps & { descriptionId: string; anchor: () => HTMLElement | null };
const ItemTooltipContext = createContext<Tooltip.Handle<TooltipPayload> | null>(null);

export function SuppressItemTooltips({ children }: { children: ReactNode }) {
    return <ItemTooltipContext.Provider value={null}>{children}</ItemTooltipContext.Provider>;
}

function UniqueBaseName({ name, game }: { name: string; game: Game }) {
    const { items } = useMarketUniqueModifiers(game);
    const key = uniqueNameKey(name);
    if (!Object.hasOwn(items, key)) return null;
    const bases = new Set(items[key]!.map((roll) => roll.base));
    const base = bases.size === 1 ? [...bases][0] : undefined;
    return base && base !== name ? <div>{base}</div> : null;
}

function UniqueModifiers({ item, name, game }: ItemCardProps & { name: string }) {
    const { items } = useMarketUniqueModifiers(game);
    const key = uniqueNameKey(name);
    const { implicit, explicit, possible, jewelSockets } = uniqueModifierLines(
        Object.hasOwn(items, key) ? items[key]! : [],
        item.baseType,
        item.signatureKind === "unique-mod-split" ? item.signatureValue : undefined,
        !!item.corrupted,
    );
    return (
        <>
            {jewelSockets && (
                <p>
                    {jewelSockets} Jewel {jewelSockets === 1 ? "Socket" : "Sockets"}
                </p>
            )}
            {(
                [
                    ["Implicit", implicit],
                    ["Explicit", explicit],
                    ["Possible variant modifiers", possible],
                ] as const
            ).map(
                ([label, lines]) =>
                    lines.length > 0 && (
                        <p key={label} className="text-[var(--item-mod)]">
                            <span className="block text-xs text-muted-foreground">{label}</span>
                            {lines.join("\n")}
                        </p>
                    ),
            )}
        </>
    );
}

function ItemCard({ item, game, descriptionId }: TooltipPayload) {
    const label =
        item.name ||
        (item.itemKey?.startsWith("unid:") ? item.baseType : item.itemKey) ||
        item.baseType ||
        "";
    const base = findItemPresentation(
        useItemPresentations(game),
        item.itemId,
        item.baseType || label,
    );
    const name = label || base?.name || "";
    const { skills, flavour, uniques } = useItemText(game);
    const knownUnique = Object.hasOwn(uniques, name);
    const itemClass = base?.itemClass ?? "";
    // A named unique and an exchange item can share a name, e.g. the PoE 2 gem Briarpatch.
    const skill = marketSkillDescription(skills, name);
    const unique =
        (knownUnique && !(item.itemId && base?.name === name)) ||
        item.itemKey?.startsWith("unid:") ||
        item.signatureKind?.startsWith("forbidden-jewel");
    const rarity = marketItemFrame(item.frameType, itemClass, !!unique, !!skill);
    const uniqueEquipment = rarity === "unique" || (rarity === "foil" && unique);
    const lore =
        item.flavour ??
        (uniqueEquipment
            ? knownUnique
                ? uniques[name]
                : undefined
            : Object.hasOwn(flavour, name)
              ? flavour[name]
              : undefined);
    const description = (!uniqueEquipment && skill) || base?.description;
    const baseName = item.baseType && item.baseType !== name ? item.baseType : undefined;
    // A unique or corrupted item's requirements and implicits can differ from the base.
    const showBaseStats =
        base && !item.details && !uniqueEquipment && !item.corrupted && item.identified !== false;
    const properties = [
        base?.stackSize && base.stackSize > 1
            ? rarity === "card"
                ? `Set of ${base.stackSize}`
                : `Maximum stack size: ${base.stackSize}`
            : "",
        showBaseStats && base.requirements ? itemSubtitle(base) : "",
    ]
        .filter(Boolean)
        .join("\n");
    return (
        <Tooltip.Popup
            role="tooltip"
            id={descriptionId}
            data-rarity={rarity}
            className="poe-item-card market-item-tooltip border bg-card text-center text-sm text-foreground shadow-xl"
        >
            <div className="poe-item-header border-b px-5 py-2 font-serif text-lg leading-tight">
                {item.displayName || name}
                {baseName && <div>{baseName}</div>}
                {!item.baseType && uniqueEquipment && item.identified !== false && (
                    <UniqueBaseName name={name} game={game} />
                )}
            </div>
            <div className="market-item-sections">
                {properties && <p>{properties}</p>}
                {item.details}
                {showBaseStats && base.implicits.length > 0 && (
                    <p className="text-[var(--item-mod)]">{base.implicits.join("\n")}</p>
                )}
                {uniqueEquipment &&
                    !item.details &&
                    item.identified !== false &&
                    item.signatureKind !== "foulborn" && (
                        <UniqueModifiers item={item} name={name} game={game} />
                    )}
                {description && (
                    <p className="text-[var(--item-mod)]">
                        {rarity === "card" && (
                            <span className="block text-xs text-muted-foreground">Reward</span>
                        )}
                        {description}
                    </p>
                )}
                {itemClass &&
                    !description &&
                    !properties &&
                    !baseName &&
                    !item.signatureValue &&
                    !base?.implicits.length && (
                        <p className="text-muted-foreground">
                            {itemClass.replace(/([a-z])([A-Z])/g, "$1 $2")}
                        </p>
                    )}
                {item.signatureValue && (
                    <p>
                        {item.signatureKind === "forbidden-jewel" &&
                        (name === "Forbidden Flame" || name === "Forbidden Flesh")
                            ? `Allocates ${item.signatureValue} if you have the matching modifier on ${name === "Forbidden Flame" ? "Forbidden Flesh" : "Forbidden Flame"}`
                            : item.signatureValue}
                    </p>
                )}
                {base?.directions && <p className="text-muted-foreground">{base.directions}</p>}
                {lore && <p className="font-serif italic text-[#cf9363]">{lore}</p>}
                {(item.identified === false || item.corrupted) && (
                    <p className="text-destructive">
                        {[
                            item.identified === false && "Unidentified",
                            item.corrupted && "Corrupted",
                        ]
                            .filter(Boolean)
                            .join(" · ")}
                    </p>
                )}
            </div>
        </Tooltip.Popup>
    );
}

export function ItemTooltip({
    item,
    game,
    children,
    openOnClick = false,
    highlighted = false,
    artLabel,
}: {
    item: TooltipItem | null;
    game?: Game;
    children: ReactElement;
    openOnClick?: boolean;
    highlighted?: boolean;
    artLabel?: string;
}) {
    const handle = useContext(ItemTooltipContext);
    const selectedGame = useItemGame(game);
    const descriptionId = useId();
    const inline = children.type === "span" || children.type === "div";
    const preview = openOnClick || inline;
    const trigger = useRef<HTMLElement | null>(null);
    const anchor = useCallback(
        () => trigger.current?.closest<HTMLElement>('[role="listbox"]') ?? trigger.current,
        [],
    );
    useEffect(() => {
        const node = trigger.current;
        if (!highlighted || !handle || !node) return;
        handle.open(node.id);
        return () => {
            if (node.hasAttribute("data-popup-open")) handle.close();
        };
    }, [highlighted, handle]);
    const attach = useCallback(
        (node: HTMLElement | null) => {
            trigger.current = node;
            if (!handle || !inline || !node) return;
            // Keep the enclosing control's tab order and selection behavior.
            const control = node.parentElement?.closest<HTMLElement>(
                "button, a[href], summary, [role=option], [role=combobox], [role=menuitem]",
            );
            if (!control) {
                if (artLabel) {
                    node.setAttribute("role", "img");
                    node.setAttribute("aria-label", artLabel);
                }
                return;
            }
            node.tabIndex = -1;
            const focus = () => {
                if (control.querySelector("[data-item-trigger]") !== node) return;
                const descriptions = new Set(
                    control.getAttribute("aria-describedby")?.split(/\s+/).filter(Boolean),
                );
                descriptions.add(descriptionId);
                control.setAttribute("aria-describedby", [...descriptions].join(" "));
                handle.open(node.id);
            };
            const blur = () => {
                if (node.hasAttribute("data-popup-open")) handle.close();
                const descriptions = control
                    .getAttribute("aria-describedby")
                    ?.split(/\s+/)
                    .filter((id) => id !== descriptionId);
                if (descriptions?.length)
                    control.setAttribute("aria-describedby", descriptions.join(" "));
                else control.removeAttribute("aria-describedby");
            };
            control.addEventListener("focus", focus);
            control.addEventListener("blur", blur);
            return () => {
                control.removeEventListener("focus", focus);
                control.removeEventListener("blur", blur);
            };
        },
        [handle, inline, artLabel, descriptionId],
    );
    if (!handle || !item) return children;
    return (
        <ItemTooltipContext.Provider value={null}>
            <Tooltip.Trigger
                handle={handle}
                ref={attach}
                data-item-trigger=""
                payload={{ item, game: selectedGame, descriptionId, anchor }}
                aria-describedby={descriptionId}
                render={children}
                tabIndex={inline ? 0 : undefined}
                delay={250}
                closeOnClick={!preview}
                onClick={
                    preview
                        ? (event) => {
                              if (!inline || event.currentTarget.tabIndex === 0)
                                  handle.open(event.currentTarget.id);
                          }
                        : undefined
                }
            />
        </ItemTooltipContext.Provider>
    );
}

export function ItemText({
    name,
    itemId,
    game,
    children,
}: {
    name: string;
    itemId?: string;
    game?: Game;
    children?: ReactNode;
}) {
    return (
        <ItemTooltip item={{ name, itemId }} game={game}>
            <span>{children ?? name}</span>
        </ItemTooltip>
    );
}

export function ItemTooltipProvider({ children }: { children: ReactNode }) {
    const [handle] = useState(() => Tooltip.createHandle<TooltipPayload>());
    return (
        <ItemTooltipContext.Provider value={handle}>
            {children}
            <Tooltip.Root handle={handle}>
                {({ payload }) => (
                    <Tooltip.Portal>
                        <Tooltip.Positioner
                            anchor={payload?.anchor}
                            side={
                                payload?.anchor()?.getAttribute("role") === "listbox"
                                    ? "right"
                                    : "top"
                            }
                            align="start"
                            sideOffset={6}
                            className="market-item-positioner z-[70]"
                        >
                            {payload && (
                                <ItemTooltipContext.Provider value={null}>
                                    <ItemCard {...payload} />
                                </ItemTooltipContext.Provider>
                            )}
                        </Tooltip.Positioner>
                    </Tooltip.Portal>
                )}
            </Tooltip.Root>
        </ItemTooltipContext.Provider>
    );
}
