import { expect, test } from "@playwright/test";
import { GAME_TOOLS } from "../../../app/data/game-tools";
import { hoverTooltip, selectValue } from "./control-helpers";

test("market item cards show game text on hover and focus while links still open item history", async ({
    page,
}, testInfo) => {
    await page.goto("/1/market/currency?league=Exchange+One");
    const scroll = page.getByRole("link", { name: "Scroll of Wisdom", exact: true });
    const card = await hoverTooltip(scroll.locator("[data-item-art]"));
    await expect(card).toContainText("Identifies an item");
    await expect(card).toHaveAttribute("data-rarity", "currency");
    expect(await scroll.getAttribute("aria-describedby")).toBe(await card.getAttribute("id"));
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await page.mouse.move(0, 0);
    await scroll.focus();
    await expect(card).toContainText("Maximum stack size");
    await scroll.press("Enter");
    await expect(
        page.getByRole("heading", { name: "Scroll of Wisdom", exact: true }),
    ).toBeVisible();

    await page.goto("/1/market/accessories?league=Allflame&q=Headhunter");
    const belt = page.getByRole("link", { name: "Headhunter", exact: true }).first();
    await hoverTooltip(belt);
    await expect(card).toHaveAttribute("data-rarity", "unique");
    await expect(card).toContainText("Leather Belt");
    for (const line of [
        "+(25-40) to maximum Life",
        "+(40-55) to Strength",
        "+(40-55) to Dexterity",
        "+(50-60) to maximum Life",
        "(20-30)% increased Damage with Hits against Rare monsters",
        "When you Kill a Rare monster, you gain its Modifiers for 60 seconds",
    ])
        await expect(card).toContainText(line);
    await expect(card).toContainText("Lavianga");
    await card.screenshot({ path: testInfo.outputPath("unique-item-tooltip.png") });
    await page.mouse.move(0, 0);
    await expect(card).toBeHidden();
});

test("the currency market and exchange scanner show the same direct rates on mobile", async ({
    page,
}) => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const path of ["/2/market/currency?", "/2/arbitrage?tab=exchange&"]) {
        await page.goto(`${path}league=Exchange+Two`);
        const rates = page.getByRole("table", { name: "Orb exchange rates" });
        await expect(rates.locator("thead [data-item-art]")).toHaveCount(4);
        await expect(
            rates
                .getByRole("row")
                .filter({ hasText: "Chaos" })
                .getByRole("cell", { name: "2", exact: true }),
        ).toBeVisible();
        await expect(
            rates
                .getByRole("row")
                .filter({ hasText: "Exalt" })
                .getByRole("cell", { name: "1/2", exact: true }),
        ).toBeVisible();
        expect(await rates.evaluate((t) => t.scrollWidth <= t.parentElement!.clientWidth)).toBe(
            true,
        );
    }
});

test("Market item cards show the PoE 2 effect on a narrow screen", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/2/market/currency?league=Exchange+Two");
    const chaos = page.getByRole("link", { name: "Chaos Orb", exact: true });
    await chaos.focus();
    const card = page.getByRole("tooltip");
    await expect(card).toContainText("Removes a random modifier and augments a Rare item");
    await expect(card).toBeInViewport({ ratio: 1 });
    await chaos.press("Escape");
    await expect(card).toBeHidden();
});

test("shows divination card rewards and lets users inspect the asking currency", async ({
    page,
}, testInfo) => {
    await page.goto("/1/market/cards?league=Exchange+One");
    const doctor = page.getByRole("link", { name: "The Doctor", exact: true });
    const card = await hoverTooltip(doctor);
    await expect(card).toHaveAttribute("data-rarity", "card");
    await expect(card).toContainText("Set of 8");
    await expect(card).toContainText("Reward");
    await expect(card).toContainText("Headhunter");
    await expect(card).toContainText("Klopek the Cannibal");
    await card.screenshot({ path: testInfo.outputPath("divination-card.png") });
    // Leave The Doctor first: its hover can keep the card open over the focused currency.
    await page.mouse.move(0, 0);
    await expect(card).toBeHidden();
    const currency = page
        .getByRole("row")
        .filter({ has: doctor })
        .locator('[data-currency="divine"]')
        .first();
    await currency.focus();
    await expect(card).toHaveAttribute("data-rarity", "currency");
    await expect(card).toContainText("Randomises the values of the random modifiers on an item");
});

test("finds a PoE 2 unique through market search and shows its own roll ranges", async ({
    page,
}, testInfo) => {
    await page.goto("/2/market/currency?league=Exchange+Two");
    const search = page.getByRole("searchbox", { name: "Search items" });
    await search.fill("headhunter");
    const catalog = page.getByRole("region", { name: "Unique item catalog" });
    await catalog.getByRole("button", { name: "Headhunter Heavy Belt" }).focus();
    const card = page.getByRole("tooltip");
    await expect(card).toHaveAttribute("data-rarity", "unique");
    for (const line of [
        "(20-30)% increased Stun Threshold",
        "Has (1-3) Charm Slot",
        "+(40-60) to maximum Life",
        "+(10-20) to Strength",
        "+(10-20) to Dexterity",
        "its Modifiers for 60 seconds",
        "Lavianga",
    ])
        await expect(card).toContainText(line);
    await expect(card).not.toContainText("increased Damage with Hits against Rare monsters");
    await card.screenshot({ path: testInfo.outputPath("poe2-headhunter.png") });
    await page.keyboard.press("Escape");
    await expect(card).toBeHidden();
    await search.fill("briarpatch");
    await catalog.getByRole("button", { name: "Briarpatch Laced Boots" }).hover();
    await expect(card).toContainText("Physical Thorns damage");
    await expect(card).not.toContainText("Casting a Spell");
    await search.fill("tabula rasa");
    await catalog.getByRole("button", { name: "Tabula Rasa Garment" }).focus();
    await expect(card).toContainText("6 Jewel Sockets");
});

test("shows the cheapest active Fracturing Orb pair and its hourly Divine equivalents", async ({
    page,
}, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 1400 });
    await page.goto("/2/market/currency?league=Price+Check");
    const link = (name: string) => page.getByRole("link", { name, exact: true });
    const value = (name: string) =>
        page
            .getByRole("row")
            .filter({ has: link(name) })
            .getByRole("cell")
            .nth(1);
    await expect(value("Orb of Annulment")).toContainText("5.88 per divine");
    await expect(value("Perfect Jeweller's Orb")).toContainText("0.7 divine");
    await expect(value("Fracturing Orb")).toContainText("1.6 divine");
    await expect(value("Fracturing Orb")).toContainText("via Chaos Orb");
    await link("Fracturing Orb").click();
    const pairs = page.getByRole("region", { name: "Exchange pairs" });
    const source = pairs.getByRole("row").filter({ hasText: "Value source" });
    await expect(source).toContainText("Chaos Orb");
    await expect(source.getByRole("cell").nth(2)).toHaveText("1.6");
    await expect(pairs.getByRole("row").filter({ hasText: "Orb of Annulment" })).toHaveCount(0);
    await pairs.getByRole("button", { name: /Show low volume pairs/ }).click();
    await expect(
        pairs.getByRole("row").filter({ hasText: "Low volume" }).getByRole("cell").nth(2),
    ).toHaveText("1.36");
    await expect(page.getByRole("img", { name: /Hourly divine/ }).locator("svg")).toBeVisible();
    await page
        .getByRole("region", { name: "Exchange item", exact: true })
        .screenshot({ path: testInfo.outputPath("fracturing.png") });
    await page.getByRole("combobox", { name: "Chart currency" }).selectOption("chaos");
    await expect(page.getByRole("img", { name: /Hourly chaos/ }).locator("svg")).toBeVisible();
    await expect(page.getByRole("region", { name: "Exchange item", exact: true })).toContainText(
        "40 chaos",
    );
    await page.getByRole("combobox", { name: "Chart currency" }).selectOption("divine");
    await page.getByRole("link", { name: /Back to markets/ }).click();
    await expect(value("Orb of Annulment")).toContainText("5.88 per divine");
    await page
        .getByRole("table")
        .filter({ has: link("Fracturing Orb") })
        .screenshot({ path: testInfo.outputPath("currency.png") });
});

for (const game of [1, 2]) {
    test(`checks every weekly entry timing in PoE ${game}`, async ({ page }, testInfo) => {
        await page.goto(`/${game}/market/rankings?league=Ranked&hour=24`);
        await page.getByRole("link", { name: "1 week", exact: true }).click();
        await expect(page).toHaveURL((url) => url.searchParams.get("hold") === "7");
        await expect(page.getByTestId("timing-summary")).toContainText("1 profitable at all 12");
        await page.getByRole("button", { name: "Compare Chaos Orb across leagues" }).click();
        const timing = page.getByRole("region", { name: "Entry timing", exact: true });
        await expect(timing.getByRole("row")).toHaveCount(4);
        await expect(timing).toContainText("12/12 profitable");
        await expect(
            page.getByRole("img", { name: /League prices from hour 24 to 192/ }).locator("svg"),
        ).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
            .toBeLessThanOrEqual(390);
        await page
            .locator("article")
            .filter({ has: timing })
            .screenshot({ path: testInfo.outputPath("weekly.png") });
        await page.getByRole("link", { name: "Backtest earlier leagues" }).click();
        await expect(page.getByText("Earlier selections at hour 24")).toBeVisible();
        await page.getByRole("combobox", { name: "Entry timing" }).selectOption("no");
        await page.getByRole("button", { name: "Run ranking" }).click();
        await expect(page).toHaveURL((url) => url.searchParams.get("timing") === "no");
        await expect(page.getByTestId("timing-summary")).toHaveCount(0);
    });
    test(`compares a custom interval across four leagues in PoE ${game}`, async ({
        page,
    }, testInfo) => {
        await page.goto(`/${game}/market/rankings?league=Ranked&hour=24`);
        await page.getByRole("spinbutton", { name: "End hour" }).fill("43");
        await page.getByRole("button", { name: "Run ranking" }).click();
        await expect(page).toHaveURL((url) => url.searchParams.get("endHour") === "43");
        const button = page.getByRole("button", { name: "Compare Chaos Orb across leagues" });
        await button.click();
        const plot = page.getByRole("img", { name: /League prices from hour 24 to 43/ });
        await expect(plot.locator("svg")).toBeVisible();
        const article = page.locator("article").filter({ has: button });
        await expect(article.getByRole("row")).toHaveCount(5);
        await expect(article.getByRole("row", { name: /Ranked/ })).toContainText("+66.0%");
        await article.getByRole("button", { name: "Change %" }).click();
        await expect(plot).toHaveAttribute("aria-label", /change from start/);
        await article.screenshot({ path: testInfo.outputPath("rankings.png") });
        await page.setViewportSize({ width: 390, height: 844 });
        await expect
            .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
            .toBeLessThanOrEqual(390);
        await article.screenshot({ path: testInfo.outputPath("rankings-mobile.png") });
        await button.click();
        await expect(plot).toHaveCount(0);
    });
}

test("offers Market alongside the other PoE 1 tools", async ({ page }) => {
    await page.goto("/1");
    const tools = page.getByRole("navigation", { name: "Path of Exile 1 tools" });
    await expect(tools.getByRole("link")).toHaveCount(GAME_TOOLS["1"].length);
    await expect(tools.getByRole("link", { name: "Boss Rota Profits" })).toHaveAttribute(
        "href",
        "/1/boss-rota",
    );
    const market = tools.getByRole("link", { name: "Market" });
    await expect(market.locator("svg").first()).toBeVisible();
    await market.click();
    await expect(page).toHaveURL(/\/1\/market\/currency/);
    await expect(tools.getByRole("link", { name: "Market" })).toHaveAttribute(
        "aria-current",
        "page",
    );
    const atlas = page.getByRole("heading", { name: "Atlas", exact: true }).locator("..");
    await expect(atlas.getByRole("link", { name: "Maps" })).toBeVisible();
    await expect(atlas.getByRole("link", { name: /Scarabs|Memories/ })).toHaveCount(0);
});

test("wraps long Cluster Jewel groups and collapses the variants after selection", async ({
    page,
}, testInfo) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(
        "/1/market/items/Large%20Cluster%20Jewel?league=Allflame&category=cluster-jewel-bases&kind=base",
    );
    const nav = page.getByRole("navigation", { name: "Item variants" });
    const rows = nav.locator("tbody tr");
    const toggle = nav.getByRole("button", { name: /Show (all|top)/ });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(await rows.count()).toBeGreaterThan(300);
    const link = nav.getByRole("link", {
        name: /^Mace or Sceptre Attacks.*Staff Attacks.* · 8 passives · ilvl 75–83$/,
    });
    const cells = link.locator("xpath=ancestor::tr").getByRole("cell");
    await expect(cells.nth(1)).toHaveText("8");
    await expect(cells.nth(2)).toHaveText("75–83");
    expect(await link.evaluate((element) => element.getClientRects().length)).toBeGreaterThan(1);
    await link
        .locator("xpath=ancestor::tr")
        .screenshot({ path: testInfo.outputPath("large-cluster-variant.png") });
    await link.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(page).toHaveURL(
        (url) => url.searchParams.get("value")?.startsWith("Mace or Sceptre Attacks") === true,
    );
    await expect(link).toHaveAttribute("aria-current", "page");
    expect(await rows.count()).toBeLessThanOrEqual(11);
});

test("a failed market sort restores the URL, rows and selected order", async ({ page }) => {
    await page.goto("/1/market/armour?league=Allflame&order=name-asc");
    const table = page.getByRole("table", { name: "Unique armour markets" });
    const sales = table.getByRole("columnheader", { name: "Likely sales" });
    const firstItem = table.getByRole("row").nth(1).getByRole("link").first();
    const itemUrl = await firstItem.getAttribute("href");
    const url = page.url();
    const delayed = Promise.withResolvers<void>();
    await page.route("**/*.data?**", async (route) => {
        await delayed.promise;
        await route.abort("failed");
    });
    await sales.getByRole("button").click();
    await expect(sales).toHaveAttribute("aria-sort", "descending");
    await expect(firstItem).toHaveAttribute("href", itemUrl!);
    delayed.resolve();
    await expect(
        page.getByText("Could not load the requested results. Showing your previous selection."),
    ).toBeVisible();
    await expect(sales).toHaveAttribute("aria-sort", "none");
    await expect(firstItem).toHaveAttribute("href", itemUrl!);
    await expect(page).toHaveURL(url);
});

test("the boss rota overview renders in the initial document", async ({ page }) => {
    const response = await page.goto("/1/boss-rota?league=Exchange+One");
    expect(response?.status()).toBe(200);
    expect(await response?.text()).toContain("Your rotas");
    await expect(page.getByRole("heading", { name: "Your rotas" })).toBeVisible();
});

test("arbitrage keeps recipe returns visible and switches between calculators", async ({
    page,
}, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/1/arbitrage?league=Exchange+One");
    const sections = page.getByRole("tablist", { name: "Arbitrage types" });
    await sections.getByRole("tab", { name: /Currency exchanges/ }).click();
    const results = page.getByRole("region", { name: "Arbitrage results" });
    await expect(results.getByRole("heading")).toBeInViewport();
    await expect(results.locator("time")).toBeVisible();
    const buffer = page.getByLabel("Price buffer (%)", { exact: true });
    const filters = page.getByRole("button", { name: "Filters", exact: true });
    await expect(buffer).toBeHidden();
    await filters.click();
    const inputVolume = page.getByRole("spinbutton", { name: "Minimum inputs traded" });
    const outputVolume = page.getByRole("spinbutton", { name: "Minimum outputs traded" });
    await inputVolume.pressSequentially("500");
    await outputVolume.fill("101");
    // The recipe's input links to its exchange page in the season market.
    const recipe = page.getByRole("link", { name: "3 × Scroll of Wisdom", exact: true });
    await expect(recipe).toHaveCount(0);
    await outputVolume.fill("100");
    await expect(recipe).toBeVisible();
    await expect(page).toHaveURL(
        (url) =>
            url.searchParams.get("minimumInputUnits24h") === "500" &&
            url.searchParams.get("minimumOutputUnits24h") === "100",
    );
    await inputVolume.fill("");
    await outputVolume.fill("");
    await buffer.fill("1");
    await page.getByRole("button", { name: "Filters (1)", exact: true }).click();
    await expect(buffer).toBeHidden();

    const row = results.getByRole("row").filter({ has: recipe });
    const output = row.getByRole("link", { name: "1 × Portal Scroll", exact: true });
    await output.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(recipe).toBeFocused();
    await expect(page.getByRole("tooltip")).toContainText("Identifies an item");
    await page.keyboard.press("Tab");
    await expect(output).toBeFocused();
    await expect(page.getByRole("tooltip")).toContainText("portal");
    await page.keyboard.press("Escape");
    const details = row.getByRole("button", { name: /Details for/ });
    const trade = row.getByRole("link", { name: "Buy Scroll of Wisdom" });
    for (const width of [390, 768]) {
        await page.setViewportSize({ width, height: 844 });
        await row.scrollIntoViewIfNeeded();
        await expect(recipe).toBeInViewport({ ratio: 1 });
        await expect(row.getByText("Profit", { exact: true })).toBeInViewport({ ratio: 1 });
        await expect(row.getByText(/%$/)).toBeInViewport({ ratio: 1 });
        await expect(trade).toBeHidden();
        await details.click();
        await expect(trade).toBeVisible();
        await expect(row.getByText("Buy inputs")).toBeVisible();
        await expect(row.getByText("Sell output")).toBeVisible();
        await expect(row.getByRole("link", { name: "Check Portal Scroll listings" })).toBeVisible();
        await details.click();
        await expect(trade).toBeHidden();
        if (width === 390)
            await row.screenshot({ path: testInfo.outputPath("arbitrage-recipe.png") });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath("arbitrage-mobile.png") });
    for (const [name, title] of [
        ["Item recipes", "3-for-1 and 5-for-1 item recipes"],
        ["Cluster Jewel rerolls", "5-for-1 Cluster Jewel rerolls"],
        ["Forbidden jewel identify", "Identify Forbidden Flame and Flesh"],
    ] as const) {
        await sections.getByRole("tab", { name: new RegExp(name) }).click();
        await expect(page.getByText(title, { exact: true })).toBeInViewport({ ratio: 1 });
    }
    await sections.getByRole("tab", { name: /Currency exchanges/ }).click();
    await expect(results.getByRole("heading")).toBeInViewport();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(details).toBeHidden();
    await expect(trade).toBeInViewport({ ratio: 1 });
    await expect(buffer).toBeVisible();
    await expect(results.getByRole("columnheader", { name: "Profit" })).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: testInfo.outputPath("arbitrage-desktop.png") });
});

test("groups categories and applies filtering and price ordering across market pages", async ({
    page,
}, testInfo) => {
    await page.goto("/1/market?league=Allflame");
    await expect(page).toHaveURL(
        (url) =>
            url.pathname === "/1/market/currency" && url.searchParams.get("league") === "Allflame",
    );
    const categories = page.getByRole("navigation", { name: "Market categories" });
    await expect(categories.getByRole("heading", { name: "Equipment & gems" })).toBeVisible();
    await categories.getByRole("link", { name: "Unique armour", exact: true }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/1/market/armour");
    await expect(
        page
            .getByRole("region", { name: "Item markets", exact: true })
            .getByRole("heading", { name: "Unique armour", level: 2, exact: true }),
    ).toBeVisible();
    await selectValue(page.getByRole("combobox", { name: "Order by" }), "price-desc");
    await selectValue(page.getByRole("combobox", { name: "Identification", exact: true }), "true");
    await selectValue(page.getByRole("combobox", { name: "Corruption", exact: true }), "false");
    await expect(page).toHaveURL(/corruption=false/);
    const rows = page.getByRole("region", { name: "Item markets" }).getByRole("row");
    await expect(rows.nth(1)).toContainText("Boots 54");
    await expect(rows.nth(1)).toContainText("57 divine");
    await page.getByRole("link", { name: "Next", exact: true }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(rows.nth(1)).toContainText("Boots 04");
    await expect(rows.last()).toContainText("Abberath's Hooves");
    await page.screenshot({ path: testInfo.outputPath("market-desktop.png"), fullPage: true });
    await page.getByRole("searchbox", { name: "Search items" }).fill("Goathide");
    await expect(page).toHaveURL(/q=Goathide/);
    await expect(page).not.toHaveURL(/page=2/);
    await expect(rows.nth(1)).toContainText("Boots 54");
    // Category links clear the search text.
    await categories.getByRole("link", { name: "Unique weapons", exact: true }).click();
    await expect(page.getByText("No markets match these filters")).toBeVisible();
    await expect(page.getByRole("searchbox", { name: "Search items" })).toHaveValue("");
    await expect(page).toHaveURL(
        (url) => url.pathname === "/1/market/weapons" && !url.searchParams.get("q"),
    );
    await selectValue(page.getByRole("combobox", { name: "Price currency" }), "chaos");
    await expect(page).toHaveURL(
        (url) =>
            url.pathname === "/1/market/weapons" && url.searchParams.get("currency") === "chaos",
    );
});

test("opens nested history, preserves variants and browsing state, and supports back and reload", async ({
    page,
}) => {
    await page.goto(
        "/1/market?league=Allflame&category=armour&q=Abberath&order=name-asc&identification=true&corruption=false",
    );
    await expect(page).toHaveURL((url) => url.pathname === "/1/market/armour");
    await page.getByRole("link", { name: "Abberath's Hooves", exact: true }).click();
    await expect(page).toHaveURL(/\/1\/market\/items\/Abberath/);
    await expect(page.getByRole("region", { name: "Item markets", exact: true })).toHaveCount(0);
    await expect(
        page.getByRole("heading", { name: "Abberath's Hooves", exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel("likely sale prices in divine")).toBeVisible();
    await selectValue(page.getByRole("combobox", { name: "Period", exact: true }), "30");
    await expect(page).toHaveURL(/days=30/);
    await page.reload();
    await expect(
        page.getByRole("heading", { name: "Abberath's Hooves", exact: true }),
    ).toBeVisible();
    await page.getByRole("link", { name: /Back to markets/ }).click();
    await expect(page.getByRole("searchbox", { name: "Search items" })).toHaveValue("Abberath");
    await expect(page.getByRole("combobox", { name: "Order by" })).toContainText("Name: A–Z");
    await page.goBack();
    await expect(
        page.getByRole("heading", { name: "Abberath's Hooves", exact: true }),
    ).toBeVisible();
});

test("lists crafting bases with likely sales, opens their item page and filters by band", async ({
    page,
}, testInfo) => {
    await page.goto("/1/market/armour-bases?league=Allflame&order=name-asc");
    const list = page.getByRole("region", { name: "Armour bases", exact: true });
    await expect(list.getByRole("columnheader", { name: /Likely sales/ })).toBeVisible();
    await expect(list.getByText("ilvl 86+ · 6 links · Body Armour · Int · Level 84")).toBeVisible();
    await expect(page.getByRole("link", { name: "Abberath's Hooves", exact: true })).toHaveCount(0);
    await selectValue(page.getByRole("combobox", { name: "Links", exact: true }), "6");
    await expect(page).toHaveURL(/baseLinks=6/);
    await expect(list.getByText(/ilvl 84–85/)).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("bases-list.png"), fullPage: true });
    await list.getByRole("link", { name: "Twilight Regalia", exact: true }).click();
    await expect(page).toHaveURL(/\/1\/market\/items\/Twilight%20Regalia/);
    await expect(
        page.getByRole("heading", { name: "Twilight Regalia", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Normal, magic and rare items together/)).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Period", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("bases-item.png"), fullPage: true });
    await page.getByRole("link", { name: /Back to markets/ }).click();
    await expect(page).toHaveURL(/\/1\/market\/armour-bases\?.*baseLinks=6/);
});

test("changes an exchange item's season and period and keeps the way back", async ({
    page,
}, testInfo) => {
    await page.goto(
        "/1/market/exchange/Currency/CurrencyIdentification?league=Exchange+One&category=currency&order=name-asc",
    );
    const heading = page.getByRole("heading", { name: "Scroll of Wisdom", exact: true });
    await expect(heading).toBeVisible();
    await selectValue(page.getByRole("combobox", { name: "Period", exact: true }), "30");
    await expect(page).toHaveURL(/days=30/);
    await expect(page.getByRole("heading", { name: /Hourly price history/ })).toContainText(
        "last 30 days",
    );
    await selectValue(page.getByRole("combobox", { name: "Season", exact: true }), "Exchange Two");
    await expect(page).toHaveURL(/league=Exchange\+Two/);
    await expect(page.getByText(/Exchange Two · Currency exchange/)).toBeVisible();
    // The way back keeps the list's filters.
    await expect(page).toHaveURL(/category=currency/);
    await expect(page).toHaveURL(/order=name-asc/);
    await page.getByRole("combobox", { name: "Chart currency" }).selectOption("chaos");
    await expect(page.getByRole("img", { name: /Hourly chaos/ }).locator("svg")).toBeVisible();
    await expect(
        page
            .getByRole("region", { name: "Price change" })
            .getByTitle("Last 3 days in six-hour blocks"),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("exchange-desktop.png"), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    // The chart redraws at the new width after the resize.
    await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBeLessThanOrEqual(390);
    await page.screenshot({ path: testInfo.outputPath("exchange-mobile.png"), fullPage: true });
    await page.getByRole("link", { name: /Back to markets/ }).click();
    await expect(page).toHaveURL((url) => url.pathname === "/1/market/currency");
    await page.goto("/1/market/currency");
    await expect(page.getByRole("combobox", { name: "Season", exact: true })).toContainText(
        "Exchange Two",
    );
    await page.goto("/1/arbitrage");
    await expect(page.getByRole("combobox", { name: "League", exact: true })).toContainText(
        "Exchange Two",
    );
});

test("redirects legacy bookmarks and displays a usable mobile history page", async ({
    page,
}, testInfo) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(
        "/1/market?realm=pc&league=Allflame&days=7&q=&currency=chaos&item=Abberath%27s+Hooves&identified=true&corrupted=false&foil=-1&kind=&value=",
    );
    await expect(page).toHaveURL(/\/market\/items\/Abberath/);
    await expect(
        page.getByRole("heading", { name: "Abberath's Hooves", exact: true }),
    ).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        390,
    );
    await page.screenshot({ path: testInfo.outputPath("market-mobile.png"), fullPage: true });
    await page.goto("/1/market/items/Missing?league=Allflame");
    await expect(
        page.getByText("No observations for this variant in the selected period."),
    ).toBeVisible();
    await page.getByRole("link", { name: /Back to markets/ }).click();
    await expect(page.getByRole("region", { name: "Item markets", exact: true })).toBeVisible();
    const toggle = page.getByRole("button", { name: "Categories: Currency" });
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await toggle.click();
    await page
        .getByRole("navigation", { name: "Market categories" })
        .getByRole("link", { name: "Unique weapons", exact: true })
        .click();
    await expect(page.getByRole("button", { name: "Categories: Unique weapons" })).toHaveAttribute(
        "aria-expanded",
        "false",
    );
    await expect(page.getByText("No markets match these filters")).toBeVisible();
});
