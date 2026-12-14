import { expect, test } from "@playwright/test";
import { selectValue } from "./control-helpers";

test("lists each game's tools under its home page link", async ({ page }) => {
    await page.goto("/");
    const first = page.getByRole("navigation", { name: "Path of Exile 1 tools" });
    await expect(first.getByRole("link")).toHaveText([
        "Path of Exile 1",
        "Crafting Calculator",
        "Idol Planner",
        "Vendor Recipe Arbitrage",
        "Boss Rota Profits",
        "Recombinator Simulator",
        "Season market",
        "Collector Gallery",
    ]);
    const second = page.getByRole("navigation", { name: "Path of Exile 2 tools" });
    await expect(second.getByRole("link")).toHaveText([
        "Path of Exile 2",
        "Game Data",
        "Crafting Calculator",
        "Exchange Prices",
        "Exchange & Reforging Arbitrage",
    ]);
    await second.getByRole("link", { name: "Crafting Calculator" }).click();
    await expect(page).toHaveURL(/\/2\/crafting/);
    await expect(second.getByRole("link", { name: "Crafting Calculator" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    await expect(
        second.getByRole("link", { name: "Exchange & Reforging Arbitrage" }),
    ).toHaveAttribute("href", "/2/arbitrage");
    await expect(first).toHaveCount(0);
});

test("filters the companion catalog, sorts by Spirit and preserves the selection", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/2/game-data/tamed-beasts");
    await expect(page.getByRole("columnheader", { name: "Base Spirit reserved" })).toBeInViewport({
        ratio: 0.99,
    });
    await page.getByRole("searchbox", { name: "Find a beast" }).fill("Deshar");
    await page.getByLabel("Region").selectOption("2");
    await page.getByLabel("Max Spirit %").fill("26.7");
    await page.getByRole("button", { name: "Base Spirit reserved" }).click();
    await expect(page.getByRole("columnheader", { name: "Base Spirit reserved" })).toHaveAttribute(
        "aria-sort",
        "ascending",
    );
    await page.reload();
    await expect(page.getByRole("rowheader", { name: "Rasp Scavenger" })).toBeVisible();
    await expect(page.getByLabel("Max Spirit %")).toHaveValue("26.7");
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await expect(page.getByRole("rowheader", { name: "Rathbreaker" })).toBeAttached();
});

test("keeps the current tool visible on narrow screens and follows nested routes", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/1/recombinator");
    const nav = page.getByRole("navigation", { name: "Path of Exile 1 tools" });
    const simulator = nav.getByRole("link", { name: "Recombinator Simulator" });
    await expect(simulator).toHaveAttribute("aria-current", "page");
    await expect(simulator).toBeInViewport({ ratio: 0.99 });
    const crafting = nav.getByRole("link", { name: "Crafting Calculator" });
    await crafting.click();
    await expect(crafting).toHaveAttribute("aria-current", "page");
    await page.goto("/1/crafting/projects");
    await expect(crafting).toHaveAttribute("aria-current", "page");
    await page.goBack();
    await page.goBack();
    await expect(simulator).toHaveAttribute("aria-current", "page");
});

test("opens the first PoE 2 Game Data entry and finds a companion's reservation", async ({
    page,
}) => {
    await page.goto("/2/");
    await page.getByRole("main").getByRole("link", { name: "Game Data" }).click();
    const entry = page
        .getByRole("navigation", { name: "Game Data", exact: true })
        .getByRole("link")
        .first();
    await expect(entry).toHaveText(/Tamed Beast companions/);
    await entry.click();
    const search = page.getByRole("searchbox", { name: "Find a beast" });
    await search.fill("rasp scavenger");
    await expect(page.getByRole("row", { name: /Rasp Scavenger/ })).toContainText(
        "26.7% / 30% / 32.7%",
    );
    await search.fill("The Vermin Lord");
    await expect(page.getByRole("row", { name: /The Vermin Lord/ })).toContainText(
        "Unavailable in client",
    );
});

test("opens the collector gallery and narrows it to a Demigod's artwork", async ({ page }) => {
    await page.goto("/1/");
    await page.getByRole("link", { name: "Collector Gallery" }).click();
    const count = page.getByRole("region", { name: "Gallery results" }).getByRole("status");
    await expect(count).toHaveText("122 items · 139 artworks");
    const search = page.getByRole("button", { name: "Search", exact: true });
    await selectValue(page.getByRole("combobox", { name: "Rarity" }), "all");
    await selectValue(page.getByRole("combobox", { name: "Sort by" }), "price-desc");
    await search.click();
    await expect(count).toHaveText("136 items · 156 artworks");
    await expect(page.getByText("Non-unique · Amethyst Ring", { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/sort=price-desc/);
    await page.getByRole("searchbox").fill("Golden Flame");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(count).toHaveText("1 item · 2 artworks");
    await expect(page.getByRole("heading", { name: "Demigod's Beacon" })).toBeVisible();
    await expect(page.getByText("Unique · Golden Flame", { exact: true })).toBeVisible();
    await expect(page.getByText("Emberwake · Bloodgrip · Soulthirst")).toBeVisible();
    const alternate = page.locator("figure").filter({ hasText: "Emberwake" });
    await expect(alternate.getByText("Historical ask")).toBeVisible();
    await expect(alternate.getByText("99 mirrors")).toBeVisible();
    await expect(alternate.getByText("Likely sales (30d)")).toBeVisible();
    await expect(alternate.getByText("Unavailable")).toBeVisible();
    await page.getByRole("link", { name: "Clear filters" }).click();
    await expect(count).toHaveText("122 items · 139 artworks");
});
