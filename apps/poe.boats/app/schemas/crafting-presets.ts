import { z } from "zod";
import { craftingRulesetRefSchema } from "./crafting-rulesets";

// The market manifest hashes purchase cohorts in the original preset order.
export const craftingPresetIds = [
    "life-block-shield",
    "es-block-shield",
    "tailwind-boots",
    "physical-bow",
    "elemental-bow",
    "suppression-chest",
    "global-defence-chest",
    "rarity-helmet",
    "energy-shield-chest",
    "strength-helical-ring",
    "sushi-rf-totem-shield",
    "sushi-rf-helmet",
    "sushi-mercenary-chest",
    "sushi-spectre-boots",
    "sushi-luminary-shield",
] as const;
export const craftingPresetIdSchema = z
    .enum(craftingPresetIds)
    .exclude([
        "es-block-shield",
        "suppression-chest",
        "energy-shield-chest",
        "sushi-luminary-shield",
    ]);
export const craftingPresetSchema = z.object({
    id: craftingPresetIdSchema,
    game: z.literal("poe1"),
    name: z.string(),
    description: z.string(),
});
export const craftingPresetInputSchema = z.object({
    game: z.enum(["poe1", "poe2"]),
    ruleset: craftingRulesetRefSchema,
    presetId: craftingPresetIdSchema,
});
export type CraftingPresetId = z.infer<typeof craftingPresetIdSchema>;
export type CraftingPreset = z.infer<typeof craftingPresetSchema>;
