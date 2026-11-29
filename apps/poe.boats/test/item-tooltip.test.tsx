// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RecipeItems } from "~/components/arbitrage/recipe-items";
import { CurrencyLabel } from "~/components/currency-label";
import { ItemTooltipProvider } from "~/components/item-tooltip";
import { ItemGameContext } from "~/context/item-game";
import { getVendorRecipes } from "~/data/vendor-recipes";
import poe1 from "../public/game-data/items-poe1.json";
import poe2 from "../public/game-data/items-poe2.json";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

function serveCatalogs() {
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
            Response.json(
                url.endsWith("items-poe1.json")
                    ? poe1
                    : url.endsWith("items-poe2.json")
                      ? poe2
                      : { flavour: {}, skills: {}, uniques: {} },
            ),
        ),
    );
}

it("inspects each vendor recipe ingredient independently and retains both source links", async () => {
    serveCatalogs();
    const recipe = getVendorRecipes("1").find(
        ({ input, output }) => input.name === "Scroll of Wisdom" && output.name === "Portal Scroll",
    )!;
    render(
        <ItemTooltipProvider>
            <RecipeItems recipe={recipe} source={recipe.source} />
        </ItemTooltipProvider>,
    );
    const [input, output] = screen.getAllByRole("link");
    expect(input?.getAttribute("href")).toBe(recipe.source);
    expect(output?.getAttribute("href")).toBe(recipe.source);
    act(() => input!.focus());
    await within(await screen.findByRole("tooltip")).findByText("Identifies an item");
    act(() => output!.focus());
    await within(await screen.findByRole("tooltip")).findByText(/Creates a portal/i);
});

it("uses the tool's game and the enclosing control's tab stop for currency artwork", async () => {
    serveCatalogs();
    const select = vi.fn();
    render(
        <ItemGameContext.Provider value="poe2">
            <ItemTooltipProvider>
                <button type="button" onClick={select}>
                    <CurrencyLabel currency="chaos" />
                </button>
            </ItemTooltipProvider>
        </ItemGameContext.Provider>,
    );
    const button = screen.getByRole("button", { name: "chaos" });
    expect(button.querySelector<HTMLElement>("[data-currency]")?.tabIndex).toBe(-1);
    act(() => button.focus());
    const tooltip = await screen.findByRole("tooltip");
    await within(tooltip).findByText(/Removes a random modifier/);
    expect(button.getAttribute("aria-describedby")).toContain(tooltip.id);
    fireEvent.click(button);
    expect(select).toHaveBeenCalledOnce();
});
