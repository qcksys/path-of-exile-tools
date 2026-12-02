import { describe, expect, it } from "vite-plus/test";
import { DIVINATION_CARD_RECIPES } from "~/data/divination-card-recipes";
import { getVendorRecipes, VENDOR_RECIPES } from "~/data/vendor-recipes";
import { findArbitrage } from "~/lib/arbitrage";
import { marketExchangeItemId } from "~/lib/market-exchange.server";
import { DEFAULT_ARBITRAGE_OPTIONS, VendorRecipeSchema } from "~/schemas/arbitrage";

const card = (name: string) => DIVINATION_CARD_RECIPES.find((recipe) => recipe.input.name === name);

describe("currency divination card recipes", () => {
    it("are valid PoE 1 card recipes with unique IDs", () => {
        expect(DIVINATION_CARD_RECIPES.length).toBeGreaterThan(40);
        for (const recipe of DIVINATION_CARD_RECIPES)
            expect(VendorRecipeSchema.parse(recipe)).toMatchObject({
                game: "1",
                category: "cards",
            });
        const poe1 = getVendorRecipes("1");
        expect(new Set(poe1.map((recipe) => recipe.id)).size).toBe(poe1.length);
        expect(getVendorRecipes("2").some((recipe) => recipe.category === "cards")).toBe(false);
        expect(VENDOR_RECIPES.some((recipe) => recipe.category === "cards")).toBe(false);
    });

    it("pay a full set's fixed currency reward", () => {
        expect(card("The Wrath")).toMatchObject({
            input: { id: "the-wrath", quantity: 8 },
            output: { id: "chaos", name: "Chaos Orb", quantity: 10 },
            source: "https://www.poewiki.net/wiki/The_Wrath",
        });
        expect(card("House of Mirrors")?.output).toEqual({
            id: "mirror",
            name: "Mirror of Kalandra",
            quantity: 1,
        });
    });

    it("leave out random, item and card rewards", () => {
        for (const name of ["Emperor's Luck", "Disdain", "The Doctor", "The Nurse", "The Immortal"])
            expect(card(name)).toBeUndefined();
    });

    it("price every card and reward on the exchange, one item per recipe ID", () => {
        const names = new Map<string, string>();
        for (const recipe of getVendorRecipes("1"))
            for (const item of [recipe.input, recipe.output]) {
                expect(names.get(item.id) ?? item.name).toBe(item.name);
                names.set(item.id, item.name);
            }
        for (const recipe of DIVINATION_CARD_RECIPES)
            for (const item of [recipe.input, recipe.output])
                expect(marketExchangeItemId("poe1", item.name), item.name).toBeTruthy();
    });

    it("rank a card set worth more than its cards", () => {
        const { opportunities } = findArbitrage(
            DIVINATION_CARD_RECIPES,
            {
                game: "1",
                league: "Standard",
                fetchedAt: "2026-12-03T00:00:00.000Z",
                unavailableCategories: [],
                quotes: {
                    "the-wrath": { value: 1, units24h: 80 },
                    "rain-of-chaos": { value: 0.5, units24h: 400 },
                    chaos: { value: 1, units24h: 10_000 },
                },
            },
            { ...DEFAULT_ARBITRAGE_OPTIONS, category: "cards" },
        );
        // 8 The Wrath at 1 chaos pay 10 chaos; 8 Rain of Chaos at 0.5 chaos pay 1 chaos, a loss.
        expect(opportunities.map(({ recipe, profit }) => [recipe.input.name, profit])).toEqual([
            ["The Wrath", 2],
        ]);
    });
});
