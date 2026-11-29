import { z } from "zod";
import type { CraftingCatalog } from "~/schemas/crafting";
import { cleanModText } from "./crafting-text";

export const itemPresentationSchema = z.object({
    name: z.string(),
    itemClass: z.string(),
    art: z.string(),
    dropLevel: z.number(),
    requirements: z
        .object({
            strength: z.number(),
            dexterity: z.number(),
            intelligence: z.number(),
            level: z.number(),
        })
        .nullable(),
    implicits: z.array(z.string()),
    description: z.string().optional(),
    directions: z.string().optional(),
    stackSize: z.number().optional(),
});
export const itemPresentationsSchema = z.record(z.string(), itemPresentationSchema);
export type ItemPresentation = z.infer<typeof itemPresentationSchema>;
export type ItemPresentations = z.infer<typeof itemPresentationsSchema>;

// GGG's ItemFrameType values, shared by both games.
const marketFrames = [
    "normal",
    "magic",
    "rare",
    "unique",
    "gem",
    "currency",
    "card",
    "quest",
    "prophecy",
    "foil",
    "foil",
    "necropolis",
    "gold",
    "breach-skill",
] as const;

export function marketItemFrame(
    frameType: number | undefined,
    itemClass: string,
    unique: boolean,
    hasSkill: boolean,
) {
    const frame = marketFrames[frameType ?? -1];
    if (frame) return frame;
    if (unique) return "unique";
    if (itemClass.replaceAll(" ", "") === "DivinationCard") return "card";
    if (hasSkill || itemClass.includes("Gem")) return "gem";
    if (itemClass.includes("Quest")) return "quest";
    if (itemClass.includes("Currency")) return "currency";
    return "normal";
}

/** Strip the game's link and formatting tags, including nested card reward formatting. */
export function itemDisplayText(text: string) {
    return cleanModText(text)
        .replace(/<<\w+>>/g, "")
        .replace(/\{\d+(?::[^}]*)?\}/g, "#")
        .replace(/<[\w:]+>\{|[{}]/g, "")
        .replaceAll("\r\n", "\n")
        .trim();
}

export function marketSkillDescription(skills: Record<string, string>, name: string) {
    if (Object.hasOwn(skills, name)) return skills[name];
    // The market names both skills of a transfigured Vaal gem, e.g. Vaal Arc (Arc of Surging).
    const pair = /^(Vaal [^(]+) \(([^()]+)\)$/.exec(name);
    if (pair && Object.hasOwn(skills, pair[1]!) && Object.hasOwn(skills, pair[2]!))
        return `${pair[1]}: ${skills[pair[1]!]}\n\n${pair[2]}: ${skills[pair[2]!]}`;
    return undefined;
}

const names = new WeakMap<ItemPresentations, Map<string, ItemPresentation>>();

export function findItemPresentation(items: ItemPresentations, id?: string, name?: string) {
    const item = id ? items[id.replace(/^poe[12]:/, "")] : undefined;
    if (item || !name) return item;
    let index = names.get(items);
    if (!index) {
        index = new Map();
        for (const entry of Object.values(items)) {
            const key = entry.name.toLowerCase();
            if (!index.get(key)?.art) index.set(key, entry);
        }
        names.set(items, index);
    }
    return index.get(name.toLowerCase());
}

export function marketItemArtUrl(asset: string | null, game: "poe1" | "poe2" = "poe1") {
    if (!asset) return "";
    const path = asset.replace(/^Art\//, "").replace(/\.(dds|png|webp)$/, "");
    if (!/^2DItems\/[\w /'-]+$/.test(path) || path.split("/").includes("..")) return "";
    return itemArtUrl(`Art/${path}.dds`, game);
}

export function craftingItemOptions(catalog: CraftingCatalog) {
    return Object.entries(catalog.bases)
        .map(([id, base]) => ({
            id,
            label: `${base.name} · ${base.item_class}`,
            item: {
                name: base.name,
                itemClass: base.item_class,
                art: "",
                dropLevel: base.drop_level,
                requirements: base.requirements,
                implicits: base.implicits.flatMap((id) =>
                    catalog.mods[id]?.text ? [cleanModText(catalog.mods[id].text)] : [],
                ),
            },
        }))
        .sort((a, b) => compareItemPresentations(a.item, b.item));
}

export function itemArtUrl(path: string, game: "poe1" | "poe2" = "poe1") {
    if (!path.startsWith("Art/2DItems/") || !path.endsWith(".dds")) return "";
    const asset = path.slice(0, -4).split("/").map(encodeURIComponent).join("/");
    return game === "poe2"
        ? `https://cdn.poe2db.tw/image/${asset}.webp`
        : `https://www.pathofexile.com/image/${asset}.png`;
}

export function itemSubtitle(item: ItemPresentation) {
    const requirements = item.requirements;
    return [
        `Base level ${item.dropLevel}`,
        requirements &&
            [
                requirements.strength && `${requirements.strength} Str`,
                requirements.dexterity && `${requirements.dexterity} Dex`,
                requirements.intelligence && `${requirements.intelligence} Int`,
            ]
                .filter(Boolean)
                .join(" / "),
        requirements?.level ? `Requires level ${requirements.level}` : "",
    ]
        .filter(Boolean)
        .join(" · ");
}

export function compareItemPresentations(a: ItemPresentation, b: ItemPresentation) {
    const requirement = (
        item: ItemPresentation,
        key: "level" | "strength" | "dexterity" | "intelligence",
    ) => item.requirements?.[key] ?? 0;
    return (
        a.itemClass.localeCompare(b.itemClass) ||
        a.dropLevel - b.dropLevel ||
        requirement(a, "level") - requirement(b, "level") ||
        requirement(a, "strength") - requirement(b, "strength") ||
        requirement(a, "dexterity") - requirement(b, "dexterity") ||
        requirement(a, "intelligence") - requirement(b, "intelligence") ||
        a.name.localeCompare(b.name)
    );
}
