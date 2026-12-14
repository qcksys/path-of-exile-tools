import { z } from "zod";
import snapshot from "~/data/tamed-beasts-poe2.json";

export const tamedBeastsSchema = z.object({
    build: z.string(),
    beasts: z.array(
        z.object({
            name: z.string().min(1),
            rarity: z.enum(["Rare", "Unique"]),
            baseSpiritPercent: z.array(z.number().positive().max(100)),
        }),
    ),
});

const catalog = tamedBeastsSchema.parse(snapshot);
export function listTamedBeasts() {
    return catalog;
}
