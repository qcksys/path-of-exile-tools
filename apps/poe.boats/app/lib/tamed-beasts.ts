import { z } from "zod";
import snapshot from "~/data/tamed-beasts-poe2.json";

export const beastFilters = z.object({
    q: z.string().max(100).optional(),
    rarity: z.enum(["Rare", "Unique"]).optional(),
    act: z.enum(["1", "2", "3", "4", "5", "6", "atlas"]).optional(),
    maxSpirit: z.coerce.number().min(0).max(100).optional(),
    sort: z.enum(["name", "rarity", "area", "spirit"]).optional(),
    order: z.enum(["asc", "desc"]).optional(),
});

export const tamedBeastsSchema = z.object({
    build: z.string(),
    icon: z.url(),
    beasts: z.array(
        z.object({
            name: z.string().min(1),
            rarity: z.enum(["Rare", "Unique"]),
            portrait: z.url().nullable(),
            encounter: z.string().nullable(),
            areas: z.array(
                z.object({
                    name: z.string(),
                    act: z.number().int().min(1).max(6).nullable(),
                    level: z.number().positive(),
                    wiki: z.boolean(),
                }),
            ),
            baseSpiritPercent: z.array(z.number().positive().max(100)),
        }),
    ),
});

const catalog = tamedBeastsSchema.parse(snapshot);
export type BeastFilters = z.infer<typeof beastFilters>;

export function listTamedBeasts({
    q,
    rarity,
    act,
    maxSpirit,
    sort = "name",
    order = "asc",
}: BeastFilters = {}) {
    const query = q?.trim().toLowerCase() ?? "";
    const beasts = catalog.beasts.filter((beast) => {
        if (rarity && beast.rarity !== rarity) return false;
        if (maxSpirit !== undefined && (beast.baseSpiritPercent[0] ?? Infinity) > maxSpirit)
            return false;
        const match =
            !query ||
            beast.name.toLowerCase().includes(query) ||
            beast.encounter?.toLowerCase().includes(query);
        return (
            (!act && match) ||
            beast.areas.some(
                (area) =>
                    (!act || String(area.act ?? "atlas") === act) &&
                    (match || area.name.toLowerCase().includes(query)),
            )
        );
    });
    beasts.sort((a, b) => {
        const value = (beast: typeof a) => {
            if (sort === "spirit") return beast.baseSpiritPercent[0];
            if (sort === "area") return beast.areas[0]?.name ?? beast.encounter ?? undefined;
            return beast[sort];
        };
        const left = value(a),
            right = value(b);
        if (left === undefined && right !== undefined) return 1;
        if (right === undefined && left !== undefined) return -1;
        const diff =
            typeof left === "number" && typeof right === "number"
                ? left - right
                : String(left).localeCompare(String(right), "en");
        return (order === "asc" ? diff : -diff) || a.name.localeCompare(b.name, "en");
    });
    return { ...catalog, beasts };
}
