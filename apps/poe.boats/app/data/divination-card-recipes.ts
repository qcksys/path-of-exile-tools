import { z } from "zod";
import type { VendorRecipe } from "~/schemas/arbitrage";
// Playwright's specs reach this module through Node's own loader, which needs the attribute.
import data from "./divination-card-recipes.json" with { type: "json" };

const itemSchema = z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    quantity: z.number().int().positive(),
});
const cardsSchema = z.object({
    cards: z.array(
        z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            stack: z.number().int().positive(),
            reward: itemSchema,
        }),
    ),
});

/**
 * PoE 1 divination cards whose full set pays a fixed amount of one currency exchange item, from
 * `scripts/generate-divination-card-recipes.ts`.
 */
export const DIVINATION_CARD_RECIPES: VendorRecipe[] = cardsSchema
    .parse(data)
    .cards.map(({ id, name, stack, reward }) => ({
        id: `1:card:${id}`,
        game: "1",
        category: "cards",
        input: { id, name, quantity: stack },
        output: reward,
        notes: "Exchange a full set with a town NPC.",
        source: `https://www.poewiki.net/wiki/${encodeURIComponent(name.replaceAll(" ", "_"))}`,
    }));
