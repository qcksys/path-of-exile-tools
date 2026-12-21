// @vitest-environment jsdom
// biome-ignore-all lint/style/useNamingConvention: React Router fixture components use PascalCase.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
    createRoutesStub,
    type MiddlewareFunction,
    RouterContextProvider,
    type ShouldRevalidateFunctionArgs,
    useLoaderData,
    useLocation,
} from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { dbContext } from "~/context";
import { createDbConnection } from "~/db/client";
import { getMarketData, getMarketExchangeItem } from "~/db/queries/market.queries";
import { recoverBrowseNavigation } from "~/lib/browse-navigation";
import Market from "~/routes/market";
import { loader as baseLoader } from "~/routes/market/base";
import MarketExchangeItem, { loader as exchangeLoader } from "~/routes/market/exchange";
import MarketIndex, { loader as listLoader } from "~/routes/market/index";
import MarketItem, { loader as itemLoader, shouldRevalidate } from "~/routes/market/item";
import { changeControl, expectControlValue } from "./control-helpers";
import { marketExchangeFixture, marketFixture } from "./market-fixtures";

vi.mock("~/components/app-header", () => ({ AppHeader: () => null }));
vi.mock("~/components/app-footer", () => ({ AppFooter: () => null }));
vi.mock("~/db/queries/market.queries", () => ({
    getMarketData: vi.fn(),
    getMarketExchangeItem: vi.fn(),
}));
vi.mock("~/hooks/use-item-presentations", () => ({
    useItemPresentations: () => ({
        "Metadata/Items/Armours/BodyArmours/BodyStr15": {
            name: "Titan Plate",
            itemClass: "Body Armour",
            art: "titan-plate.png",
            dropLevel: 68,
            requirements: null,
            implicits: [],
        },
    }),
}));
const context = new RouterContextProvider();
context.set(dbContext, createDbConnection("mysql://user:pass@example.invalid/test"));

beforeEach(() => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => marketFixture(filters));
    vi.mocked(getMarketExchangeItem).mockImplementation(async (_db, input) =>
        marketExchangeFixture(input),
    );
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

function showMarket(
    path = "/1/market/armour?league=Allflame&order=name-asc&page=2",
    recover = false,
) {
    const Routes = createRoutesStub([
        {
            path: "/1/market",
            middleware: recover ? [recoverBrowseNavigation as MiddlewareFunction] : [],
            Component: () => (
                <>
                    <Market />
                    <output aria-label="Current URL">
                        {useLocation().pathname}
                        {useLocation().search}
                    </output>
                </>
            ),
            children: [
                {
                    path: ":category?",
                    loader: ({ request, params }) =>
                        listLoader({
                            request,
                            context,
                            params: { category: params.category },
                            pattern: "/1/market/:category?",
                            url: new URL(request.url),
                        }),
                    Component: () => <MarketIndex loaderData={useLoaderData()} />,
                },
                {
                    path: "items/:item",
                    loader: ({ request, params }) =>
                        itemLoader({
                            request,
                            context,
                            params: { item: params.item! },
                            pattern: "/1/market/items/:item",
                            url: new URL(request.url),
                        }),
                    Component: () => <MarketItem loaderData={useLoaderData()} />,
                },
                {
                    path: "exchange/*",
                    loader: ({ request, params }) =>
                        exchangeLoader({
                            request,
                            context,
                            params: { "*": params["*"]! },
                            pattern: "/1/market/exchange/*",
                            url: new URL(request.url),
                        }),
                    Component: () => <MarketExchangeItem loaderData={useLoaderData()} />,
                },
                {
                    path: "bases/:base",
                    loader: ({ request, params }) =>
                        baseLoader({
                            request,
                            context,
                            params: { base: params.base! },
                            pattern: "/1/market/bases/:base",
                            url: new URL(request.url),
                        }),
                },
            ],
        },
    ]);
    return render(<Routes initialEntries={[path]} />);
}

it("renders list and detail through the layout outlet and restores browsing state", async () => {
    // The file's first navigations load each route cold, which can pass findBy's 1 s default.
    const cold = { timeout: 5000 };
    showMarket();
    fireEvent.click(await screen.findByRole("link", { name: "Abberath's Hooves" }, cold));
    expect(await screen.findByRole("heading", { name: "Abberath's Hooves" }, cold)).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Item markets" })).toBeNull();
    expect(screen.getAllByRole("navigation", { name: "Market categories" })).toHaveLength(1);
    const atlas = within(screen.getByRole("heading", { name: "Atlas" }).parentElement!);
    expect(atlas.getByRole("link", { name: "Maps" })).toBeTruthy();
    expect(atlas.getByRole("link", { name: "Threads" }).getAttribute("href")).toMatch(
        /^\/1\/market\/threads\?/,
    );
    expect(atlas.queryByRole("link", { name: "Scarabs" })).toBeNull();
    expect(atlas.queryByRole("link", { name: "Memories" })).toBeNull();
    expect(screen.getByLabelText("Current URL").textContent).toContain(
        "/1/market/items/Abberath's%20Hooves?",
    );
    expect(getMarketData).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ item: "Abberath's Hooves", page: 2, category: "armour" }),
        "history",
    );
    fireEvent.click(screen.getByRole("link", { name: /Back to markets/ }));
    await screen.findByRole("region", { name: "Item markets" }, cold);
    expect(screen.getByLabelText("Current URL").textContent).toMatch(/^\/1\/market\/armour\?/);
    expect(screen.getByLabelText("Current URL").textContent).not.toContain("category=");
    expect(screen.getByLabelText("Current URL").textContent).toContain("page=2");
    expect(screen.getByLabelText("Current URL").textContent).toContain("order=name-asc");
    expect(screen.queryByRole("region", { name: "Item price history" })).toBeNull();
});

it("shows the spike-protected ask across currencies and folds each currency's own ask", async () => {
    showMarket();
    const cell = (await screen.findByText("9 listed")).closest("td")!;
    const lines = () => [...cell.querySelectorAll("p")].map((price) => price.textContent);
    // The 10–20 chaos asks sit under half the median beside 1–3 divine, so they are bait.
    expect(lines()).toEqual([
        "1.2 divine",
        "9 listed",
        "1/15 divine as 10 chaos · 4 listed",
        "1 divine 5 listed",
    ]);
    const details = cell.querySelector("details")!;
    expect(details.open).toBe(false);
    expect(details.querySelector("summary")!.textContent).toBe("2 currencies");
    // Stash listings follow the same value display as exchange items, noting a listed amount.
    fireEvent.click(screen.getByRole("button", { name: "Chaos Orb" }));
    expect(lines()).toEqual([
        "180 chaos",
        "9 listed",
        "10 chaos 4 listed",
        "150 chaos as 1 divine · 5 listed",
    ]);
});

function exchangeRow(table: HTMLElement, name: string) {
    return within(table).getByRole("link", { name }).closest("tr")!;
}

it("shows exchange-traded items with their value, trend, volume and most traded pair", async () => {
    showMarket("/1/market?league=Allflame&category=armour");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    const row = exchangeRow(table, "Scroll of Wisdom");
    const cells = [...row.querySelectorAll("td")].map((cell) => cell.textContent);
    expect(cells).toEqual([
        "Scroll of Wisdom",
        "75,000 per divinevia Chaos Orb",
        "24h-5%3d—7d+25%",
        // Units traded in the latest 6 hours, day and 7 days, as the stash rows chart likely sales.
        "6h2K1d2K7d6K",
        "10 divine",
        "1Chaos Orb⇄for500Scroll of Wisdom",
    ]);
    expect(screen.getByText("1 on the exchange · 1 variants")).toBeTruthy();
    expect(
        within(table).getByRole("link", { name: "Scroll of Wisdom" }).getAttribute("href"),
    ).toMatch(/^\/1\/market\/exchange\/Currency\/CurrencyIdentification\?.*category=armour/);
});

it.each([
    { price: 300, adaptive: "2 divine≈ 300 chaos", chaos: "300 chaos", divine: "2 divine" },
    { price: 1, adaptive: "1 chaos≈ 150 per divine", chaos: "1 chaos", divine: "150 per divine" },
    {
        price: 1 / 30,
        adaptive: "30 per chaos≈ 4,500 per divine",
        chaos: "30 per chaos",
        divine: "4,500 per divine",
    },
])(
    "switches exchange values between adaptive, chaos and divine for a $price chaos item",
    async ({ price, adaptive, chaos, divine }) => {
        vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
            const fixture = marketFixture(filters);
            return {
                ...fixture,
                exchange: fixture.exchange.map((row) => ({
                    ...row,
                    price: price / fixture.priceRates.chaos!,
                })),
            };
        });
        showMarket("/1/market?league=Allflame&category=armour");
        const table = await screen.findByRole("table", { name: "Unique armour exchange" });
        const value = () => exchangeRow(table, "Scroll of Wisdom").cells[1]!.querySelector("p")!;
        expect(value().textContent).toBe(divine);
        fireEvent.click(screen.getByRole("button", { name: "Adaptive" }));
        expect(value().textContent).toBe(adaptive);
        fireEvent.click(screen.getByRole("button", { name: "Chaos Orb" }));
        expect(value().textContent).toBe(chaos);
        fireEvent.click(screen.getByRole("button", { name: "Divine Orb" }));
        expect(value().textContent).toBe(divine);
        expect(
            screen.getByRole("button", { name: "Divine Orb" }).getAttribute("aria-pressed"),
        ).toBe("true");
    },
);

it("marks an exchange price from an earlier day and names its conversion", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        return {
            ...fixture,
            exchange: fixture.exchange.map((row) => ({
                ...row,
                current: false,
                hour: 1_792_810_800,
                via: { itemId: "Metadata/Items/Currency/CurrencyModValues", name: "Divine Orb" },
            })),
        };
    });
    showMarket("/1/market?league=Allflame&category=armour");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    const value = exchangeRow(table, "Scroll of Wisdom").cells[1]!;
    expect(value.textContent).toContain("Last traded 2026-10-24 03:00 UTC");
    expect(value.textContent).toContain("via Divine Orb");
    expect(value.querySelector("p")!.className).toContain("text-muted-foreground");
});

it("labels exchange items without a price by whether they traded", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const row = { ...fixture.exchange[0]!, price: null, current: false, volume: null };
        return {
            ...fixture,
            exchange: [
                { ...row, hour: null, history: Array(7).fill(null), change: null, pair: null },
                { ...row, itemId: "Metadata/Items/Currency/CurrencyPortal", name: "Portal Scroll" },
            ],
        };
    });
    showMarket("/1/market?league=Allflame&category=armour");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    expect(exchangeRow(table, "Scroll of Wisdom").cells[1]!.textContent).toBe(
        "No trades in 7 days",
    );
    expect(exchangeRow(table, "Portal Scroll").cells[1]!.textContent).toBe("No rate");
});

it("opens an exchange item's page with its history and returns to the list", async () => {
    showMarket("/1/market?league=Allflame&category=armour&order=name-asc&days=30");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    fireEvent.click(within(table).getByRole("link", { name: "Scroll of Wisdom" }));
    const page = await screen.findByRole("region", { name: "Exchange item" });
    expect(within(page).getByRole("heading", { level: 2 }).textContent).toBe("Scroll of Wisdom");
    // The list's period sets the hourly history's window.
    expect(getMarketExchangeItem).toHaveBeenLastCalledWith(expect.anything(), {
        realm: "pc",
        league: "Allflame",
        days: "30",
        itemId: "Metadata/Items/Currency/CurrencyIdentification",
    });
    expect(page.textContent).toContain("Traded in the latest hour");
    expect(page.textContent).toContain("75,000 per divine");
    // The last two trades fall in one six-hour block.
    const change = within(page).getByText("Price change").closest("div")!;
    expect([...change.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
        "24h",
        "3d",
        "7d",
    ]);
    expect([...change.querySelectorAll("dd")].map((value) => value.textContent)).toEqual([
        "-5%",
        "—",
        "+25%",
    ]);
    expect(change.querySelectorAll("dd svg")).toHaveLength(2);
    expect(
        within(page).getByRole("heading", { level: 3, name: /Hourly price history/ }).textContent,
    ).toContain("last 30 days");
    expectControlValue(screen.getByRole("combobox", { name: "Period" }), "30");
    expectControlValue(screen.getByRole("combobox", { name: "Season" }), "Allflame");
    expect(screen.getByRole("combobox", { name: "Realm" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Price currency" })).toBeNull();
    const pairs = within(page).getByRole("region", { name: "Exchange pairs" });
    expect(
        within(pairs)
            .getAllByRole("row")
            .map((row) => (row as HTMLTableRowElement).cells[0]!.textContent),
    ).toEqual(["Traded against", "Chaos OrbValue source", "Divine Orb"]);
    const history = within(page).getByRole("region", { name: "Price history" });
    fireEvent.click(
        within(history).getByRole("button", { name: "Divine Orb per Scroll of Wisdom" }),
    );
    expect(
        within(history)
            .getByRole("button", { name: "Divine Orb per Scroll of Wisdom" })
            .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.click(within(page).getByRole("link", { name: /Back to markets/ }));
    await screen.findByRole("region", { name: "Item markets" });
    expect(screen.getByLabelText("Current URL").textContent).toMatch(/^\/1\/market\/armour\?/);
    expect(screen.getByLabelText("Current URL").textContent).toContain("order=name-asc");
});

it("hides an exchange item's low volume pairs until asked, leaving their series with them", async () => {
    vi.mocked(getMarketExchangeItem).mockImplementation(async (_db, input) => {
        const fixture = marketExchangeFixture(input);
        return {
            ...fixture,
            history: {
                ...fixture.history,
                pairs: fixture.history.pairs.map((pair) => ({
                    ...pair,
                    lowVolume: pair.name === "Divine Orb",
                })),
            },
        };
    });
    showMarket("/1/market?league=Allflame&category=armour");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    fireEvent.click(within(table).getByRole("link", { name: "Scroll of Wisdom" }));
    const page = await screen.findByRole("region", { name: "Exchange item" });
    const pairs = within(page).getByRole("region", { name: "Exchange pairs" });
    const history = within(page).getByRole("region", { name: "Price history" });
    const pairNames = () =>
        within(pairs)
            .getAllByRole("row")
            .map((row) => (row as HTMLTableRowElement).cells[0]!.textContent);
    const toggle = within(pairs).getByRole("button", { name: "Show low volume pairs (1)" });
    const divineSeries = "Divine Orb per Scroll of Wisdom";
    const pressed = (name: string) =>
        within(history).getByRole("button", { name }).getAttribute("aria-pressed");

    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(pairNames()).toEqual(["Traded against", "Chaos OrbValue source"]);
    expect(within(history).queryByRole("button", { name: divineSeries })).toBeNull();

    fireEvent.click(toggle);
    expect(pairNames()).toEqual([
        "Traded against",
        "Chaos OrbValue source",
        "Divine OrbLow volume",
    ]);
    fireEvent.click(within(history).getByRole("button", { name: divineSeries }));
    expect(pressed(divineSeries)).toBe("true");

    // Hiding the charted pair falls back to the value series.
    fireEvent.click(toggle);
    expect(within(history).queryByRole("button", { name: divineSeries })).toBeNull();
    expect(pressed("Divine value")).toBe("true");
});

it("offers no low volume toggle when an exchange item has none", async () => {
    showMarket("/1/market?league=Allflame&category=armour");
    const table = await screen.findByRole("table", { name: "Unique armour exchange" });
    fireEvent.click(within(table).getByRole("link", { name: "Scroll of Wisdom" }));
    const page = await screen.findByRole("region", { name: "Exchange item" });
    expect(within(page).queryByRole("button", { name: /low volume/ })).toBeNull();
});

it("answers 404 for an item outside the exchange catalogue", async () => {
    await expect(
        exchangeLoader({
            request: new Request("https://example.invalid/1/market/exchange/Unknown?league=X"),
            context,
            params: { "*": "Unknown" },
            pattern: "/1/market/exchange/*",
            url: new URL("https://example.invalid/1/market/exchange/Unknown"),
        }),
    ).rejects.toMatchObject({ status: 404 });
});

it("shows fractions of a divine below 0.01 and keeps the original listing", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        return {
            ...fixture,
            chaosRates: { ...fixture.chaosRates, alch: 0.04965 },
            rows: fixture.rows.map((row) => ({
                ...row,
                prices: {
                    chaos: { count: 32, min: 1, median: 1, max: 1 },
                    alch: { count: 1, min: 1, median: 1, max: 1 },
                    divine: { count: 1, min: 6, median: 6, max: 6 },
                },
            })),
        };
    });
    showMarket();
    const cell = (await screen.findByText("34 listed")).closest("td")!;
    expect([...cell.querySelectorAll("p")].map((price) => price.textContent)).toEqual([
        "1/150 divine",
        "34 listed",
        "1/3,021 divine as 1 alch · 1 listed",
        "1/150 divine as 1 chaos · 32 listed",
        "6 divine 1 listed",
    ]);
    expect(cell.querySelector("summary")!.textContent).toBe("3 currencies");
    fireEvent.click(screen.getByRole("button", { name: "Adaptive" }));
    expect(cell.querySelector("p")!.textContent).toBe("1 chaos≈ 1/150 divine");
    fireEvent.click(screen.getByRole("button", { name: "Divine Orb" }));
    expect(cell.querySelector("p")!.textContent).toBe("1/150 divine");
});

it("applies search and filters after a pause, resets pagination, and keeps filters but not the search on category navigation", async () => {
    showMarket();
    const search = await screen.findByRole("searchbox", { name: "Search items" });
    search.focus();
    fireEvent.change(search, { target: { value: "Goat" } });
    fireEvent.change(search, { target: { value: "Goathide" } });
    expect(screen.getByLabelText("Current URL").textContent).not.toContain("q=");
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                q: "Goathide",
                page: 1,
                order: "name-asc",
                category: "armour",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("q=Goathide"),
    );
    expect(getMarketData).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ q: "Goat" }),
        "list",
    );
    expect(document.activeElement).toBe(search);
    expect((search as HTMLInputElement).value).toBe("Goathide");

    changeControl(screen.getByRole("combobox", { name: "Identification" }), {
        target: { value: "true" },
    });
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ q: "Goathide", identification: "true", category: "armour" }),
            "list",
        ),
    );
    // The category links follow the URL, which commits after the loader runs.
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("identification=true"),
    );
    fireEvent.click(
        within(screen.getByRole("navigation", { name: "Market categories" })).getByRole("link", {
            name: "Unique weapons",
        }),
    );
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                q: "",
                identification: "true",
                page: 1,
                category: "weapons",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(
            screen.getByRole("link", { name: "Unique weapons" }).getAttribute("aria-current"),
        ).toBe("page"),
    );
    expect(screen.getByLabelText("Current URL").textContent).toMatch(/^\/1\/market\/weapons\?/);
    await waitFor(() =>
        expect(
            (screen.getByRole("searchbox", { name: "Search items" }) as HTMLInputElement).value,
        ).toBe(""),
    );
});

it("searches unique equipment uncorrupted by default and carries only a changed corruption filter", async () => {
    showMarket("/1/market/armour?league=Allflame");
    const url = () => screen.getByLabelText("Current URL").textContent;
    const category = (name: string) =>
        within(screen.getByRole("navigation", { name: "Market categories" })).getByRole("link", {
            name,
        });
    const categoryHref = (name: string) => category(name).getAttribute("href");
    expectControlValue(await screen.findByRole("combobox", { name: "Corruption" }), "false");
    expect(getMarketData).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.not.objectContaining({ corruption: expect.anything() }),
        "list",
    );
    expect(categoryHref("Currency")).not.toContain("corruption=");

    changeControl(screen.getByRole("combobox", { name: "Corruption" }), {
        target: { value: "true" },
    });
    await waitFor(() => expect(url()).toContain("corruption=true"));
    expect(categoryHref("Unique weapons")).toContain("corruption=true");

    changeControl(screen.getByRole("combobox", { name: "Corruption" }), {
        target: { value: "false" },
    });
    await waitFor(() => expect(url()).toContain("corruption=false"));
    expect(categoryHref("Currency")).not.toContain("corruption=");
    fireEvent.click(category("Currency"));
    await waitFor(() => expect(url()).toMatch(/^\/1\/market\/currency\?/));
    // Currency markets do not split by identification or corruption, so neither filter shows.
    await screen.findByRole("combobox", { name: "Order by" });
    expect(screen.queryByRole("combobox", { name: "Corruption" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Identification" })).toBeNull();
});

it("offers no stash tab choice and drops one from an older link", async () => {
    showMarket("/1/market/armour?league=Allflame&tab=other");
    const url = () => screen.getByLabelText("Current URL").textContent;
    await screen.findByRole("combobox", { name: "Period" });
    expect(screen.queryByRole("combobox", { name: "Stash tabs" })).toBeNull();
    expect(getMarketData).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.not.objectContaining({ tab: expect.anything() }),
        "list",
    );
    fireEvent.click(await screen.findByRole("link", { name: "Abberath's Hooves" }));
    await screen.findByRole("heading", { name: "Abberath's Hooves" });
    expect(url()).not.toContain("tab=");
});

it("changes an exchange item's season and period and keeps the way back to the list", async () => {
    showMarket(
        "/1/market/exchange/Currency/CurrencyIdentification?league=Allflame&category=armour&order=name-asc",
    );
    await screen.findByRole("region", { name: "Exchange item" });
    const url = () => screen.getByLabelText("Current URL").textContent;
    changeControl(screen.getByRole("combobox", { name: "Period" }), { target: { value: "90" } });
    await waitFor(() =>
        expect(getMarketExchangeItem).toHaveBeenLastCalledWith(expect.anything(), {
            realm: "pc",
            league: "Allflame",
            days: "90",
            itemId: "Metadata/Items/Currency/CurrencyIdentification",
        }),
    );
    changeControl(await screen.findByRole("combobox", { name: "Season" }), {
        target: { value: "Standard" },
    });
    await waitFor(() =>
        expect(getMarketExchangeItem).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ league: "Standard", days: "90" }),
        ),
    );
    expect(url()).toMatch(/^\/1\/market\/exchange\/Currency\/CurrencyIdentification\?/);
    expect(url()).toContain("category=armour");
    expect(url()).toContain("order=name-asc");
});

it("redirects category query links to the category path", async () => {
    const response = await listLoader({
        request: new Request(
            "https://example.invalid/1/market?league=Allflame&category=weapons&order=listings-desc&currency=chaos",
        ),
        context,
        params: {},
        pattern: "/1/market/:category?",
        url: new URL("https://example.invalid/1/market"),
    });
    if (!(response instanceof Response)) throw new Error("Expected redirect");
    expect(response.status).toBe(308);
    const url = new URL(response.headers.get("Location")!, "https://example.invalid");
    expect(url.pathname).toBe("/1/market/weapons");
    expect(url.searchParams.has("category")).toBe(false);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
        league: "Allflame",
        order: "listings-desc",
        currency: "chaos",
    });
    expect(getMarketData).not.toHaveBeenCalled();
});

it("redirects the bare market path to the default category, keeping its filters", async () => {
    const response = await listLoader({
        request: new Request(
            "https://example.invalid/1/market?league=Allflame&order=listings-desc&priceMin=5",
        ),
        context,
        params: {},
        pattern: "/1/market/:category?",
        url: new URL("https://example.invalid/1/market"),
    });
    if (!(response instanceof Response)) throw new Error("Expected redirect");
    expect(response.status).toBe(308);
    const url = new URL(response.headers.get("Location")!, "https://example.invalid");
    expect(url.pathname).toBe("/1/market/currency");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
        league: "Allflame",
        order: "listings-desc",
        priceMin: "5",
    });
    expect(getMarketData).not.toHaveBeenCalled();
});

it("redirects PoE 2 realm links to the PoE 2 market, searching for their item", async () => {
    const list = await listLoader({
        request: new Request(
            "https://example.invalid/1/market?realm=poe2&league=Rites&q=Wisdom&item=Exalted%20Orb",
        ),
        context,
        params: {},
        pattern: "/1/market/:category?",
        url: new URL("https://example.invalid/1/market"),
    });
    if (!(list instanceof Response)) throw new Error("Expected redirect");
    expect(list.status).toBe(308);
    const url = new URL(list.headers.get("Location")!, "https://example.invalid");
    expect(url.pathname).toBe("/2/market/currency");
    expect(Object.fromEntries(url.searchParams)).toEqual({
        league: "Rites",
        days: "7",
        q: "Exalted Orb",
    });
    const item = await exchangeLoader({
        request: new Request(
            "https://example.invalid/1/market/exchange/Currency/CurrencyAddModToRare?realm=poe2&league=Rites&category=armour",
        ),
        context,
        params: { "*": "Currency/CurrencyAddModToRare" },
        pattern: "/1/market/exchange/*",
        url: new URL("https://example.invalid/1/market/exchange/x"),
    });
    if (!(item instanceof Response)) throw new Error("Expected redirect");
    expect(item.headers.get("Location")).toMatch(
        /^\/2\/market\/exchange\/Currency\/CurrencyAddModToRare\?league=Rites&.*category=all/,
    );
    expect(getMarketData).not.toHaveBeenCalled();
    expect(getMarketExchangeItem).not.toHaveBeenCalled();
});

it("rejects unknown category paths", async () => {
    await expect(
        listLoader({
            request: new Request("https://example.invalid/1/market/nonsense"),
            context,
            params: { category: "nonsense" },
            pattern: "/1/market/:category?",
            url: new URL("https://example.invalid/1/market/nonsense"),
        }),
    ).rejects.toMatchObject({ status: 404 });
});

it("links between the variants of an item", async () => {
    showMarket("/1/market/items/Abberath's%20Hooves?league=Allflame&category=armour");
    const variants = await screen.findByRole("navigation", { name: "Item variants" });
    expect(
        within(variants)
            .getByRole("link", { name: /Standard/ })
            .getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(within(variants).getByRole("link", { name: /Corrupted/ }));
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                item: "Abberath's Hooves",
                corrupted: "true",
                category: "armour",
            }),
            "history",
        ),
    );
});

it("links a unique's merged market to each of its link counts", async () => {
    showMarket("/1/market/items/Loreweave?league=Allflame&category=armour");
    const variants = await screen.findByRole("navigation", { name: "Item variants" });
    expect(
        within(variants)
            .getAllByRole("link")
            .map((link) => link.firstChild?.textContent),
    ).toEqual(["Any links", "6L", "0–4L"]);
    expect(
        within(variants)
            .getByRole("link", { name: /Any links/ })
            .getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(within(variants).getByRole("link", { name: /6L/ }));
    await waitFor(
        () =>
            expect(getMarketData).toHaveBeenLastCalledWith(
                expect.anything(),
                expect.objectContaining({ item: "Loreweave", links: "6" }),
                "history",
            ),
        { timeout: 5000 },
    );
    expect(
        (await screen.findByText(/Identified · 6L/, undefined, { timeout: 5000 })).textContent,
    ).toBe("Identified · 6L");
    expect(
        within(screen.getByRole("navigation", { name: "Item variants" }))
            .getByRole("link", { name: /6L/ })
            .getAttribute("aria-current"),
    ).toBe("page");
});

it("lists many variants as their best sellers, with prices, until all are shown", async () => {
    showMarket(
        "/1/market/items/Forbidden%20Flesh?league=Allflame&category=forbidden&kind=forbidden-jewel&value=Notable%2025",
    );
    const variants = await screen.findByRole("navigation", { name: "Item variants" });
    expect(within(variants).getByRole("heading").textContent).toContain("(30)");
    const table = within(variants).getByRole("table", { name: "Item variants" });
    const rows = () => within(table).getAllByRole("row").slice(1);
    const cells = (row: HTMLElement) =>
        within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent);
    // The top 10 by sales, then the selected variant, which is below them.
    expect(rows()).toHaveLength(11);
    // Each variant's spike-protected lowest ask: 6–12 chaos asks have no bait under half the median.
    expect(cells(rows()[0]!)).toEqual([
        "Templar · Inquisitor",
        "Pious Path",
        "1/25 divine",
        "3",
        "30",
    ]);
    expect(cells(rows()[1]!).slice(0, 2)).toEqual(["Other notables", "Notable 1"]);
    expect(
        within(table).getByRole("link", { name: "Notable 25" }).getAttribute("aria-current"),
    ).toBe("page");
    fireEvent.click(within(variants).getByRole("button", { name: "Show all 30" }));
    expect(rows()).toHaveLength(30);
    fireEvent.click(within(variants).getByRole("button", { name: "Show top 10" }));
    expect(rows()).toHaveLength(11);
    fireEvent.click(within(variants).getByRole("button", { name: "Show all 30" }));
    fireEvent.click(within(variants).getByRole("link", { name: "Notable 26" }));
    await waitFor(() =>
        expect(
            within(variants).getByRole("link", { name: "Notable 26" }).getAttribute("aria-current"),
        ).toBe("page"),
    );
    expect(rows()).toHaveLength(11);
});

it("prices tier 3 temple rooms alone and with the Apex at each area level", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const market = (signatureValue: string, median: number, signatureKind = "temple-room") => ({
            ...fixture.variants[0]!,
            itemKey: "Chronicle of Atzoatl",
            name: null,
            baseType: "Chronicle of Atzoatl",
            signatureKind,
            signatureValue,
            listingCount: 2,
            prices: { chaos: { count: 2, min: median, median, max: median } },
        });
        return {
            ...fixture,
            variants: [
                market("Locus of Corruption (Tier 3)", 10),
                market("Apex of Atzoatl · Area level 84 + Locus of Corruption (Tier 3)", 40),
                market("Apex of Atzoatl · Area level 83 + Doryani's Institute (Tier 3)", 30),
                market("Hall of Lords (Tier 2)", 3),
                market("Apex of Atzoatl · Area level 83", 20),
                market("Locus of Corruption", 12, "temple"),
                market("Apex of Atzoatl · Area level 84 · 500%+ increased Soul Core chance", 60),
                market("Apex of Atzoatl · Area level 83 · 100–199% increased Soul Core chance", 25),
            ],
        };
    });
    showMarket(
        "/1/market/items/Chronicle%20of%20Atzoatl?league=Allflame&kind=temple-room&value=Locus%20of%20Corruption%20(Tier%203)",
    );
    const variants = await screen.findByRole(
        "navigation",
        { name: "Item variants" },
        { timeout: 5000 },
    );
    const matrix = within(variants).getByRole("table", {
        name: "Tier 3 room prices with the Apex",
    });
    expect(
        within(matrix)
            .getAllByRole("row")
            .map((row) => [...row.children].map((cell) => cell.textContent)),
    ).toEqual([
        ["Tier 3 room", "Room open", "With Apex, area level 83", "With Apex, area level 84"],
        ["Locus of Corruption", "1/15 divine2 listings", "—", "1/3.75 divine2 listings"],
        ["Doryani's Institute", "—", "1/5 divine2 listings", "—"],
    ]);
    expect(
        within(matrix)
            .getByRole("link", {
                name: "Apex of Atzoatl · Area level 84 + Locus of Corruption (Tier 3)",
            })
            .getAttribute("href"),
    ).toContain("kind=temple-room");
    const soulCores = within(variants).getByRole("table", {
        name: "Apex prices by Soul Core chance",
    });
    expect(
        within(soulCores)
            .getAllByRole("row")
            .map((row) => [...row.children].map((cell) => cell.textContent)),
    ).toEqual([
        ["Increased Soul Core chance", "Apex, area level 83", "Apex, area level 84"],
        ["0–99%", "—", "—"],
        ["100–199%", "1/6 divine2 listings", "—"],
        ["200–299%", "—", "—"],
        ["300–399%", "—", "—"],
        ["400–499%", "—", "—"],
        ["500%+", "—", "1/2.5 divine2 listings"],
    ]);
});

it("lists a Chronicle's many markets with their Apex, room and Soul Core chance", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const market = (signatureValue: string) => ({
            ...fixture.variants[0]!,
            itemKey: "Chronicle of Atzoatl",
            name: null,
            baseType: "Chronicle of Atzoatl",
            signatureKind: "temple-room",
            signatureValue,
        });
        return {
            ...fixture,
            variants: [
                market("Apex of Atzoatl · Area level 84 · 300–399% increased Soul Core chance"),
                ...Array.from({ length: 20 }, (_, index) => market(`Room ${index} (Tier 1)`)),
            ],
        };
    });
    showMarket(
        "/1/market/items/Chronicle%20of%20Atzoatl?league=Allflame&kind=temple-room&value=Room%200%20(Tier%201)",
    );
    const variants = await screen.findByRole(
        "navigation",
        { name: "Item variants" },
        { timeout: 5000 },
    );
    const list = within(variants).getByRole("table", { name: "Item variants" });
    expect(
        within(list)
            .getAllByRole("columnheader")
            .slice(0, 4)
            .map((cell) => cell.firstChild?.textContent),
    ).toEqual(["Market", "Apex", "Room", "Soul Core chance"]);
    fireEvent.change(within(list).getByRole("textbox", { name: "Filter Apex" }), {
        target: { value: "84" },
    });
    expect(
        within(list)
            .getAllByRole("row")
            .slice(1)
            .map((row) => within(row).getAllByRole("cell")[3]!.textContent),
    ).toEqual(["300–399%"]);
});

describe("a map's variant table", () => {
    const identified = ["1–6 mods", "8 mods"].flatMap((mods) =>
        ["Atlas Drops 100–119%", "Atlas Drops 60–79%"].flatMap((atlasDrops) =>
            ["0%", "20%", "40%"].flatMap((delirium) =>
                ["", " · Mirage · Apex Sentinel · Memory"].map(
                    (rest) => `${mods} · ${atlasDrops} · Delirium ${delirium}${rest}`,
                ),
            ),
        ),
    );
    const unidentified = "Unidentified · Delirium 40%";

    beforeEach(() => {
        vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
            const fixture = marketFixture(filters);
            return {
                ...fixture,
                variants: [...identified, unidentified].map((signatureValue, index) => ({
                    ...fixture.variants[0]!,
                    signatureKind: "map",
                    signatureValue,
                    identified: signatureValue !== unidentified,
                    corrupted: signatureValue === unidentified,
                    periodSales: 100 - index,
                })),
            };
        });
    });

    const show = async (search = "") => {
        showMarket(
            `/1/market/items/Map%20(Tier%2016)?league=Allflame&category=maps&kind=map&value=x${search}`,
        );
        return screen.findByRole("navigation", { name: "Item variants" }, { timeout: 5000 });
    };
    const rows = (variants: HTMLElement) =>
        within(within(variants).getByRole("table", { name: "Item variants" }))
            .getAllByRole("row")
            .slice(1);
    const cells = (row: HTMLElement) =>
        within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent);

    it("splits each signature into its own columns and keeps the full label on the link", async () => {
        const variants = await show();
        fireEvent.click(within(variants).getByRole("button", { name: "Show all 25" }));
        expect(cells(rows(variants)[1]!).slice(0, 6)).toEqual([
            "1–6 mods",
            "100–119%",
            "0%",
            "Mirage + Apex Sentinel",
            "Memory",
            "—",
        ]);
        expect(cells(rows(variants)[24]!).slice(0, 6)).toEqual([
            "Unidentified",
            "—",
            "40%",
            "—",
            "—",
            "Corrupted",
        ]);
        expect(
            within(variants).getByRole("link", {
                name: "1–6 mods · Atlas Drops 100–119% · Delirium 0% · Mirage · Apex Sentinel · Memory",
            }),
        ).toBeTruthy();
        expect(
            within(variants).getByRole("link", { name: `${unidentified} · Corrupted` }),
        ).toBeTruthy();
    });

    it("sorts by band order rather than by label", async () => {
        const variants = await show();
        fireEvent.click(within(variants).getByRole("button", { name: "Atlas Drops" }));
        // Alphabetically, 100–119% would sort before 60–79%. The rows re-sort after the click.
        await waitFor(() => expect(cells(rows(variants)[0]!)[1]).toBe("60–79%"));
    });

    it("offers toggles only for the bands this map has", async () => {
        const variants = await show();
        const influence = within(variants).getByRole("group", { name: "Influence" });
        expect(within(influence).getByRole("button", { name: "Memory: any" })).toBeTruthy();
        expect(within(influence).queryByRole("button", { name: "Shaper: any" })).toBeNull();
        const delirium = within(variants).getByRole("group", { name: "Delirium" });
        expect(within(delirium).queryByRole("button", { name: "100%: any" })).toBeNull();
        const content = within(variants).getByRole("group", { name: "Content" });
        expect(within(content).getByRole("button", { name: "None: any" })).toBeTruthy();
        expect(within(content).getByRole("button", { name: "Apex Sentinel: any" })).toBeTruthy();
        expect(
            within(content).queryByRole("button", { name: "Viridian Wildwood: any" }),
        ).toBeNull();
    });

    it("narrows the rows through the URL and carries the filter to the other variants", async () => {
        const variants = await show("&page=3");
        fireEvent.click(
            within(within(variants).getByRole("group", { name: "Mods" })).getByRole("button", {
                name: "8 mods: any",
            }),
        );
        fireEvent.click(
            within(within(variants).getByRole("group", { name: "Delirium" })).getByRole("button", {
                name: "0%: any",
            }),
        );
        await waitFor(() =>
            expect(within(variants).getByRole("status").textContent).toBe(
                "4 of 25 variants match these filters",
            ),
        );
        expect(rows(variants)).toHaveLength(4);
        await waitFor(() =>
            expect(screen.getByLabelText("Current URL").textContent).toContain("mapDelirium=0"),
        );
        const url = screen.getByLabelText("Current URL").textContent;
        expect(url).toContain("mapMods=8");
        expect(url).toContain("mapDelirium=0");
        expect(url).not.toContain("page=");
        const link = within(variants).getByRole("link", {
            name: "8 mods · Atlas Drops 100–119% · Delirium 0%",
        });
        expect(link.getAttribute("href")).toContain("mapMods=8");
        expect(link.getAttribute("href")).toContain("kind=map");
    });

    it("filters by identification and corruption", async () => {
        const variants = await show();
        fireEvent.click(
            within(within(variants).getByRole("group", { name: "Identification" })).getByRole(
                "button",
                { name: "Identified: any" },
            ),
        );
        await waitFor(() =>
            expect(within(variants).getByRole("status").textContent).toContain("24 of 25"),
        );
        expect(rows(variants)).toHaveLength(10);
        fireEvent.click(
            within(within(variants).getByRole("group", { name: "Corruption" })).getByRole(
                "button",
                { name: "Corrupted: any" },
            ),
        );
        await waitFor(() =>
            expect(within(variants).getByRole("status").textContent).toContain("0 of 25"),
        );
        expect(within(variants).getByText("No rows match these filters.")).toBeTruthy();
    });

    it("clears a corruption filter the page loaded with", async () => {
        const variants = await show("&corruption=true");
        expect(within(variants).getByRole("status").textContent).toContain("1 of 25");
        const toggle = (name: string) =>
            fireEvent.click(
                within(within(variants).getByRole("group", { name: "Corruption" })).getByRole(
                    "button",
                    { name },
                ),
            );
        toggle("Corrupted: included");
        await waitFor(() =>
            expect(within(variants).getByRole("status").textContent).toContain("24 of 25"),
        );
        toggle("Corrupted: excluded");
        await waitFor(() => expect(within(variants).queryByRole("status")).toBeNull());
        await waitFor(() =>
            expect(screen.getByLabelText("Current URL").textContent).not.toContain("corruption="),
        );
    });

    it("applies filters already set on the map list", async () => {
        const variants = await show("&mapInfluence=memory");
        expect(within(variants).getByRole("status").textContent).toContain("12 of 25");
        expect(
            within(within(variants).getByRole("group", { name: "Influence" })).getByRole("button", {
                name: "Memory: included",
            }),
        ).toBeTruthy();
    });

    it("keeps maps carrying an included content among others", async () => {
        const variants = await show("&mapContent=mirage");
        expect(within(variants).getByRole("status").textContent).toContain("12 of 25");
        expect(
            within(within(variants).getByRole("group", { name: "Content" })).getByRole("button", {
                name: "Mirage: included",
            }),
        ).toBeTruthy();
    });

    it("does not repeat Unidentified on the selected variant", async () => {
        vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
            const fixture = marketFixture(filters);
            return {
                ...fixture,
                history: fixture.history.map((row) => ({
                    ...row,
                    identified: false,
                    signatureKind: "map",
                    signatureValue: unidentified,
                })),
            };
        });
        showMarket("/1/market/items/Map%20(Tier%2016)?league=Allflame&category=maps");
        expect((await screen.findByText(unidentified)).textContent).toBe(unidentified);
    });

    it("falls back to the grouped table for a value it cannot split", async () => {
        vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
            const fixture = marketFixture(filters);
            return {
                ...fixture,
                variants: [...identified, "Something else"].map((signatureValue) => ({
                    ...fixture.variants[0]!,
                    signatureKind: "map",
                    signatureValue,
                })),
            };
        });
        const variants = await show();
        expect(within(variants).getByRole("columnheader", { name: /Group/ })).toBeTruthy();
        expect(within(variants).queryByRole("group", { name: "Mods" })).toBeNull();
    });
});

it("skips the item loader when only the variant table's filters change", () => {
    const check = (current: string, next: string) =>
        shouldRevalidate({
            currentUrl: new URL(`https://example.invalid/1/market/items/Map?${current}`),
            nextUrl: new URL(`https://example.invalid/1/market/items/Map?${next}`),
            defaultShouldRevalidate: true,
        } as ShouldRevalidateFunctionArgs);
    expect(
        check("kind=map&page=2", "kind=map&mapMods=8&corruption=true&identification=false"),
    ).toBe(false);
    expect(check("kind=map&value=a", "kind=map&value=b")).toBe(true);
    expect(check("days=7&mapMods=8", "days=30&mapMods=8")).toBe(true);
});

it("lists every temple market as the Chronicle's page does, each linking to its page", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        // A category page has no item, so the fixture lists no variants to copy.
        const market = (signatureValue: string, median: number, signatureKind = "temple-room") => ({
            itemKey: "Chronicle of Atzoatl",
            name: null,
            baseType: "Chronicle of Atzoatl",
            frameType: 0,
            identified: true,
            corrupted: false,
            signatureKind,
            signatureValue,
            signatureData: null,
            links: null,
            periodSales: 1,
            latestHour: fixture.rows[0]!.hour,
            listingCount: 2,
            prices: { chaos: { count: 2, min: median, median, max: median } },
        });
        return {
            ...fixture,
            exchange: [],
            hasMore: false,
            rows: [],
            variants: [
                market("Locus of Corruption (Tier 3)", 10),
                market("Apex of Atzoatl · Area level 84 + Locus of Corruption (Tier 3)", 40),
                market("Apex of Atzoatl · Area level 83 · 100–199% increased Soul Core chance", 25),
                market("Hall of War (Tier 2)", 3),
                market("Locus of Corruption", 12, "temple"),
            ],
        };
    });
    showMarket("/1/market/temples?league=Allflame");
    const temples = await screen.findByRole(
        "region",
        { name: "Temple markets" },
        { timeout: 5000 },
    );
    const cells = (table: HTMLElement) =>
        within(table)
            .getAllByRole("row")
            .map((row) => [...row.children].map((cell) => cell.textContent));
    expect(
        cells(within(temples).getByRole("table", { name: "Tier 3 room prices with the Apex" })),
    ).toEqual([
        ["Tier 3 room", "Room open", "With Apex, area level 83", "With Apex, area level 84"],
        ["Locus of Corruption", "1/15 divine2 listings", "—", "1/3.75 divine2 listings"],
    ]);
    expect(
        cells(within(temples).getByRole("table", { name: "Apex prices by Soul Core chance" }))[2],
    ).toEqual(["100–199%", "1/6 divine2 listings", "—"]);
    // Markets outside both tables, such as tier 2 rooms, list with every other market.
    const list = within(temples).getByRole("table", { name: "Item variants" });
    expect(
        within(list).getByRole("link", { name: "Hall of War (Tier 2)" }).getAttribute("href"),
    ).toMatch(/^\/1\/market\/items\/Chronicle%20of%20Atzoatl\?.*kind=temple-room/);
    expect(
        within(list)
            .getAllByRole("columnheader")
            .slice(0, 4)
            .map((cell) => cell.firstChild?.textContent),
    ).toEqual(["Market", "Apex", "Room", "Soul Core chance"]);
    const shown = () =>
        within(list)
            .getAllByRole("row")
            .slice(1)
            .map((row) =>
                within(row)
                    .getAllByRole("cell")
                    .slice(0, 4)
                    .map((cell) => cell.textContent),
            );
    expect(shown()).toContainEqual([
        "Apex of Atzoatl · Area level 83 · 100–199% increased Soul Core chance",
        "Area level 83",
        "—",
        "100–199%",
    ]);
    expect(shown()).toContainEqual([
        "Locus of Corruption",
        "—",
        "Crafting: Locus of Corruption",
        "—",
    ]);
    // Each column filters the rows, and the search reads them all.
    fireEvent.change(within(list).getByRole("textbox", { name: "Filter Apex" }), {
        target: { value: "84" },
    });
    expect(shown().map(([market]) => market)).toEqual([
        "Apex of Atzoatl · Area level 84 + Locus of Corruption (Tier 3)",
    ]);
    fireEvent.change(within(list).getByRole("textbox", { name: "Filter Apex" }), {
        target: { value: "" },
    });
    const minimumSoulCores = within(list).getByRole("spinbutton", {
        name: "Minimum Soul Core chance",
    });
    fireEvent.change(minimumSoulCores, { target: { value: "100" } });
    expect(shown().map(([market]) => market)).toEqual([
        "Apex of Atzoatl · Area level 83 · 100–199% increased Soul Core chance",
    ]);
    fireEvent.change(minimumSoulCores, { target: { value: "200" } });
    expect(within(list).getByText("No rows match these filters.")).toBeTruthy();
    fireEvent.change(minimumSoulCores, { target: { value: "" } });
    fireEvent.change(within(temples).getByRole("searchbox", { name: "Search Item variants" }), {
        target: { value: "crafting" },
    });
    expect(shown().map(([market]) => market)).toEqual(["Locus of Corruption"]);
    expect(screen.getByText(/· 5 markets$/)).toBeTruthy();
    expect(screen.queryByRole("navigation", { name: "Market pages" })).toBeNull();
    // Its filters are the Chronicle page's: the list's search and order would not apply.
    expect(screen.queryByRole("searchbox", { name: "Search items" })).toBeNull();
    expect(screen.getByRole("searchbox", { name: "Search Item variants" })).toBeTruthy();
    const leagueMechanics = within(
        screen.getByRole("heading", { name: "League mechanics" }).parentElement!,
    );
    expect(leagueMechanics.getByRole("link", { name: "Temples" }).getAttribute("href")).toMatch(
        /^\/1\/market\/temples\?/,
    );
});

it("lists gem markets with level, quality and corruption columns that filter the list", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const [row] = fixture.rows;
        const gem = (
            itemKey: string,
            baseType: string,
            signatureValue: string,
            corrupted = true,
        ) => ({
            ...row!,
            itemKey,
            name: null,
            baseType,
            category: "gems" as const,
            corrupted,
            signatureKind: "gem",
            signatureValue,
        });
        return {
            ...fixture,
            exchange: [],
            hasMore: false,
            rows: [
                gem("Fireball", "Fireball", "Level 20 (max) · Quality 20%", false),
                gem("Fireball", "Fireball", "Level 21 · Quality 20%"),
                gem("Fireball", "Fireball", "Level 21 · Quality 21–23% · Twice corrupted"),
                gem(
                    "Kinetic Bolt of Fragmentation",
                    "Kinetic Bolt",
                    "Level 1–19 · Quality 0–19%",
                    false,
                ),
            ],
        };
    });
    showMarket("/1/market/gems?league=Allflame&gemCorruption=-none");
    const table = await screen.findByRole("table", { name: "Skill gems markets" });
    const [, ...rows] = within(table).getAllByRole("row");
    expect(
        rows.map((row) =>
            within(row)
                .getAllByRole("cell")
                .slice(1, 4)
                .map((cell) => cell.textContent),
        ),
    ).toEqual([
        ["20 (max)", "20%", "Not corrupted"],
        ["21", "20%", "Corrupted"],
        ["21", "21–23%", "Twice corrupted"],
        ["1–19", "0–19%", "Not corrupted"],
    ]);
    // The variant moved to the columns; a transfigured gem still names its base gem.
    expect(within(rows[1]!).getByRole("link", { name: "Fireball" }).textContent).toBe("Fireball");
    expect(within(rows[3]!).getByRole("link").textContent).toBe(
        "Kinetic Bolt of FragmentationKinetic Bolt",
    );

    const corruption = within(table).getByRole("combobox", { name: "Filter Corruption" });
    expect(corruption).toHaveProperty("value", "-none");
    expect(within(corruption).getByRole("option", { name: "Custom" })).toBeTruthy();
    fireEvent.change(within(table).getByRole("combobox", { name: "Filter Level" }), {
        target: { value: "21" },
    });
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ gemLevel: "21", gemCorruption: "-none", page: 1 }),
            "list",
        ),
    );
    const level = screen.getByRole("group", { name: "Gem level" });
    expect(within(level).getByRole("button", { name: "Over Max: included" })).toBeTruthy();

    fireEvent.change(within(table).getByRole("combobox", { name: "Filter Corruption" }), {
        target: { value: "twice" },
    });
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("gemCorruption=twice"),
    );
});

it("pairs Forbidden Flame and Flesh by notable under their class and ascendancy", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const [row] = fixture.rows;
        const jewel = (name: string, notable: string, chaos: number) => ({
            ...row!,
            itemKey: name,
            name,
            baseType: name === "Forbidden Flame" ? "Crimson Jewel" : "Cobalt Jewel",
            category: "forbidden" as const,
            signatureKind: "forbidden-jewel",
            signatureValue: notable,
            prices: { chaos: { count: 4, min: chaos, median: chaos, max: chaos } },
        });
        return {
            ...fixture,
            exchange: [],
            hasMore: false,
            rows: [
                jewel("Forbidden Flame", "Pious Path", 100),
                jewel("Forbidden Flesh", "Pious Path", 200),
                jewel("Forbidden Flesh", "Shaper of Flames", 50),
            ],
        };
    });
    showMarket("/1/market/forbidden?league=Allflame");
    const templar = await screen.findByRole("region", { name: "Templar" });
    const pious = within(
        within(templar).getByRole("table", { name: "Inquisitor notables" }),
    ).getAllByRole("row")[1]!;
    expect(within(pious).getAllByRole("cell")[0]!.textContent).toBe("Pious Path");
    expect(within(pious).getAllByRole("cell")[3]!.textContent).toBe("2 divine");
    const witch = screen.getByRole("region", { name: "Witch" });
    const shaper = within(
        within(witch).getByRole("table", { name: "Elementalist notables" }),
    ).getAllByRole("row")[1]!;
    expect(within(shaper).getAllByRole("cell")[1]!.textContent).toBe("Not listed");
    expect(within(shaper).getAllByRole("cell")[3]!.textContent).toBe("—");
    expect(
        within(screen.getByRole("navigation", { name: "Classes" }))
            .getAllByRole("link")
            .map((link) => link.textContent),
    ).toEqual(["Witch", "Templar"]);
    // Each jewel charts its recent likely sales, as other market tabs do.
    expect(within(pious).getAllByRole("cell")[1]!.querySelectorAll("svg")).toHaveLength(3);
    expect(within(pious).getAllByRole("cell")[4]!.textContent).toBe("4");
});

function showForbiddenPairs(search: string) {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const [row] = fixture.rows;
        const flame = (notable: string, chaos: number | null, periodSales: number) => ({
            ...row!,
            itemKey: "Forbidden Flame",
            name: "Forbidden Flame",
            baseType: "Crimson Jewel",
            category: "forbidden" as const,
            signatureKind: "forbidden-jewel",
            signatureValue: notable,
            periodSales,
            prices:
                chaos === null
                    ? null
                    : { chaos: { count: 4, min: chaos, median: chaos, max: chaos } },
        });
        const flesh = (notable: string, chaos: number) => ({
            ...flame(notable, chaos, 0),
            itemKey: "Forbidden Flesh",
            name: "Forbidden Flesh",
            baseType: "Cobalt Jewel",
        });
        return {
            ...fixture,
            exchange: [],
            hasMore: false,
            rows: [
                flame("Pious Path", 100, 1),
                flesh("Pious Path", 100),
                flame("Righteous Providence", 50, 9),
                flesh("Righteous Providence", 50),
                flame("Augury of Penitence", null, 4),
            ],
        };
    });
    showMarket(`/1/market/forbidden?league=Allflame${search}`);
}

async function forbiddenNotables() {
    const table = await screen.findByRole("table", { name: "Inquisitor notables" });
    return within(table)
        .getAllByRole("row")
        .slice(1)
        .map((row) => within(row).getAllByRole("cell")[0]!.textContent);
}

it("orders Forbidden pairs by likely sales by default", async () => {
    showForbiddenPairs("");
    expect(await forbiddenNotables()).toEqual([
        "Righteous Providence",
        "Augury of Penitence",
        "Pious Path",
    ]);
});

it("orders Forbidden pairs by price with unpriced pairs last in either direction", async () => {
    showForbiddenPairs("&order=price-desc");
    expect(await forbiddenNotables()).toEqual([
        "Pious Path",
        "Righteous Providence",
        "Augury of Penitence",
    ]);
    cleanup();
    showForbiddenPairs("&order=price-asc");
    expect(await forbiddenNotables()).toEqual([
        "Righteous Providence",
        "Pious Path",
        "Augury of Penitence",
    ]);
});

it("sorts Forbidden pairs from the price and sales column headers", async () => {
    showForbiddenPairs("&order=sales-asc");
    expect(await forbiddenNotables()).toEqual([
        "Pious Path",
        "Augury of Penitence",
        "Righteous Providence",
    ]);
    const table = screen.getByRole("table", { name: "Inquisitor notables" });
    expect(
        within(table).getByRole("columnheader", { name: "Likely sales" }).getAttribute("aria-sort"),
    ).toBe("ascending");
    fireEvent.click(within(table).getByRole("button", { name: "Pair" }));
    await waitFor(() =>
        expect(
            within(screen.getByRole("table", { name: "Inquisitor notables" }))
                .getByRole("columnheader", { name: "Pair" })
                .getAttribute("aria-sort"),
        ).toBe("descending"),
    );
    expect(await forbiddenNotables()).toEqual([
        "Pious Path",
        "Righteous Providence",
        "Augury of Penitence",
    ]);
});

it("prices each variant link", async () => {
    showMarket("/1/market/items/Abberath's%20Hooves?league=Allflame&category=armour");
    const variants = await screen.findByRole("navigation", { name: "Item variants" });
    const link = within(variants).getByRole("link", { name: /Corrupted/ });
    expect(link.textContent).toBe("Corrupted1/25 divine · 1 sales");
});

it("links an identified unique to its unidentified market", async () => {
    showMarket("/1/market/items/Abberath's%20Hooves?league=Allflame&category=armour");
    const variants = await screen.findByRole("navigation", { name: "Item variants" });
    expect(within(variants).getByRole("heading").textContent).toContain(
        "Variants of Abberath's Hooves",
    );
    const unidentified = within(variants).getByRole("link", { name: /Unidentified/ });
    expect(unidentified.getAttribute("aria-current")).toBeNull();
    fireEvent.click(unidentified);
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                item: "unid:2DItems/Armours/Boots/AbberathsHooves",
                identified: "false",
            }),
            "history",
        ),
    );
});

it("values Watcher's Eye mods and links each to its own market", async () => {
    showMarket(
        "/1/market/items/Watcher's%20Eye?league=Allflame&category=jewels&kind=watchers-eye&value=",
    );
    const section = await screen.findByRole("region", { name: "Mod values" });
    const table = within(section).getByRole("table", { name: "Mod values" });
    fireEvent.click(
        within(table).getByRole("link", { name: "Haste: #% increased Movement Speed" }),
    );
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                item: "Watcher's Eye",
                kind: "watchers-eye",
                value: "3 mods: Haste: #% increased Movement Speed",
            }),
            "history",
        ),
    );
});

it("redirects legacy query links while preserving every variant field", async () => {
    const response = await listLoader({
        request: new Request(
            "https://example.invalid/1/market?item=unid%3AArt%2FUnique&identified=false&corrupted=true&foil=3&kind=watchers-eye&value=a%2Fb&currency=alt",
        ),
        context,
        params: {},
        pattern: "/1/market",
        url: new URL("https://example.invalid/1/market"),
    });
    expect(response).toBeInstanceOf(Response);
    if (!(response instanceof Response)) throw new Error("Expected redirect");
    expect(response.status).toBe(308);
    const url = new URL(response.headers.get("Location")!, "https://example.invalid");
    expect(decodeURIComponent(url.pathname)).toBe("/1/market/items/unid:Art/Unique");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
        identified: "false",
        corrupted: "true",
        kind: "watchers-eye",
        value: "a/b",
        currency: "alt",
    });
    expect(getMarketData).not.toHaveBeenCalled();
});

it("keeps an empty detail route navigable", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => ({
        ...marketFixture(filters),
        history: [],
    }));
    showMarket("/1/market/items/Missing?league=Allflame");
    expect(
        await screen.findByText("No observations for this variant in the selected period."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /Back to markets/ })).toBeTruthy();
});

it("shows successive sorts before data arrives and restores the loaded table when the latest request fails", async () => {
    const path = "/1/market/armour?league=Allflame&order=name-asc&page=2";
    window.history.replaceState(null, "", path);
    try {
        showMarket(path, true);
        const table = await screen.findByRole("table", { name: "Unique armour markets" });
        const sales = within(table).getByRole("button", { name: "Likely sales" });
        const sort = () => sales.closest("th")?.getAttribute("aria-sort");
        const first = Promise.withResolvers<ReturnType<typeof marketFixture>>();
        const second = Promise.withResolvers<ReturnType<typeof marketFixture>>();
        vi.mocked(getMarketData)
            .mockImplementationOnce(() => first.promise)
            .mockImplementationOnce(() => second.promise);
        fireEvent.click(sales);
        await waitFor(() => expect(sort()).toBe("descending"));
        fireEvent.click(sales);
        await waitFor(() => expect(sort()).toBe("ascending"));
        second.reject(new Error("Offline"));
        await waitFor(() => expect(sort()).toBe("none"));
        first.reject(new Error("Superseded"));
        expect(screen.getByText("Page 2")).toBeTruthy();
        expect(screen.getByLabelText("Current URL").textContent).toBe(path);
        expect(getMarketData).toHaveBeenCalledTimes(3);
    } finally {
        window.history.replaceState(null, "", "/");
    }
});

it("sorts and filters the market list from its table headers through the URL", async () => {
    showMarket();
    const table = await screen.findByRole("table", { name: "Unique armour markets" });
    const itemHeader = within(table).getByRole("columnheader", { name: /Item \/ variant/ });
    expect(itemHeader.getAttribute("aria-sort")).toBe("ascending");
    fireEvent.click(within(table).getByRole("button", { name: "Likely sales" }));
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ order: "sales", page: 1, category: "armour" }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(
            within(screen.getByRole("table", { name: "Unique armour markets" }))
                .getByRole("columnheader", { name: /Likely sales/ })
                .getAttribute("aria-sort"),
        ).toBe("descending"),
    );

    const minimum = within(screen.getByRole("table", { name: "Unique armour markets" })).getByRole(
        "spinbutton",
        { name: "Minimum Lowest asking price" },
    );
    fireEvent.change(minimum, { target: { value: "1.5" } });
    expect(getMarketData).not.toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ priceMin: 1.5 }),
        "list",
    );
    fireEvent.keyDown(minimum, { key: "Enter" });
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("priceMin=1.5"),
    );

    const text = within(screen.getByRole("table", { name: "Unique armour markets" })).getByRole(
        "textbox",
        { name: "Filter Item / variant" },
    );
    fireEvent.change(text, { target: { value: "Goathide" } });
    fireEvent.blur(text);
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ q: "Goathide", priceMin: 1.5, order: "sales", page: 1 }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(
            (screen.getByRole("searchbox", { name: "Search items" }) as HTMLInputElement).value,
        ).toBe("Goathide"),
    );
});

it("keeps the column filters visible when they match nothing", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => ({
        ...marketFixture(filters),
        rows: [],
        hasMore: false,
    }));
    showMarket("/1/market/armour?league=Allflame&priceMin=999");
    const table = await screen.findByRole("table", { name: "Item markets" });
    expect(within(table).getByRole("status").textContent).toContain(
        "No markets match these filters",
    );
    expect(
        (
            within(table).getByRole("spinbutton", {
                name: "Minimum Lowest asking price",
            }) as HTMLInputElement
        ).value,
    ).toBe("999");
});

it("searches, filters and sorts hourly observations in the browser", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const [row] = fixture.history;
        return {
            ...fixture,
            history: [3, 7, 5].map((listingCount, index) => ({
                ...row!,
                hour: row!.hour + index * 3600,
                listingCount,
            })),
        };
    });
    showMarket("/1/market/items/Abberath's%20Hooves?league=Allflame");
    await screen.findByRole("table", { name: "Hourly observations" });
    // The rows re-sort and re-filter after each change, so each read finds the table again.
    const table = () => screen.getByRole("table", { name: "Hourly observations" });
    const listings = () =>
        within(table())
            .getAllByRole("row")
            .slice(1)
            .map((row) => within(row).getAllByRole("cell")[2]!.textContent);
    expect(listings()).toEqual(["5", "7", "3"]);

    fireEvent.click(within(table()).getByRole("button", { name: "Listings observed" }));
    await waitFor(() => expect(listings()).toEqual(["7", "5", "3"]));

    fireEvent.change(
        within(table()).getByRole("spinbutton", { name: "Minimum Listings observed" }),
        { target: { value: "4" } },
    );
    await waitFor(() => expect(listings()).toEqual(["7", "5"]));

    fireEvent.change(screen.getByRole("searchbox", { name: "Search Hourly observations" }), {
        target: { value: "12:00" },
    });
    await waitFor(() => expect(listings()).toEqual(["5"]));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Hourly observations" }), {
        target: { value: "no such hour" },
    });
    await waitFor(() =>
        expect(within(table()).getByText("No rows match these filters.")).toBeTruthy(),
    );
    expect(getMarketData).toHaveBeenCalledTimes(1);
});

it("shows one merged price history in the value display at each hour's rate", async () => {
    vi.mocked(getMarketData).mockImplementation(async (_db, filters) => {
        const fixture = marketFixture(filters);
        const [row] = fixture.history;
        if (!row) return fixture;
        return {
            ...fixture,
            history: ([{ divine: 1, chaos: 100 }, { divine: 1 }] as Record<string, number>[]).map(
                (priceRates, index) => ({
                    ...row!,
                    hour: row!.hour + index * 3600,
                    priceRates,
                }),
            ),
        };
    });
    showMarket("/1/market/items/Abberath's%20Hooves?league=Allflame&currency=divine");
    const history = await screen.findByRole("region", { name: "Item price history" });
    // The price change follows the selected price currency, not the value display.
    const change = within(history).getByRole("region", { name: "Price change" });
    expect(change.querySelector("p")!.textContent).toBe("Lowest asking price in divine");
    expect([...change.querySelectorAll("dd")].map((value) => value.textContent)).toEqual([
        "+11%",
        "—",
        "+33%",
    ]);
    expect(within(history).queryByRole("link", { name: "chaos" })).toBeNull();
    expect(within(history).queryByRole("link", { name: "divine" })).toBeNull();
    expect(
        within(history).getAllByRole("img", { name: /Hourly lowest and average asking/ }),
    ).toHaveLength(1);
    const table = within(history).getByRole("table", { name: "Hourly observations" });
    const asks = () =>
        within(table)
            .getAllByRole("row")
            .slice(1)
            .map((tableRow) => within(tableRow).getAllByRole("cell")[1]!.textContent);
    expect(asks()).toEqual(["1/75 divine", "1/75 divine"]);
    // The newest hour has no chaos rate, so it shows divine only; the older one is 100 chaos per divine.
    fireEvent.click(screen.getByRole("button", { name: "Adaptive" }));
    expect(asks()).toEqual(["1/75 divine", "1.33 chaos≈ 1/75 divine"]);
    fireEvent.click(within(history).getByRole("button", { name: "Chaos Orb" }));
    expect(asks()).toEqual(["1/75 divine", "1.33 chaos"]);
    fireEvent.click(within(history).getByRole("button", { name: "Divine Orb" }));
    expect(asks()).toEqual(["1/75 divine", "1/75 divine"]);
    expect(within(history).getByRole("img", { name: /likely sale prices in divine/ })).toBeTruthy();

    // The value display carries from the item page back to the list.
    fireEvent.click(screen.getByRole("link", { name: /Back to markets/ }));
    await screen.findByRole("region", { name: "Item markets" });
    expect(screen.getByRole("button", { name: "Divine Orb" }).getAttribute("aria-pressed")).toBe(
        "true",
    );
});

it("opens a crafting base's item page and returns to the filtered list", async () => {
    showMarket("/1/market/armour-bases?league=Allflame&baseClass=Body%20Armour&ilvl=86");
    const url = () => screen.getByLabelText("Current URL").textContent;
    const table = await screen.findByRole("table", { name: "Armour bases markets" });
    expect(
        within(table).getByText("ilvl 86+ · 6 links · Body Armour · Str · Level 73"),
    ).toBeTruthy();
    expect(within(table).getByRole("columnheader", { name: /Likely sales/ })).toBeTruthy();
    fireEvent.click(within(table).getByRole("link", { name: "Titan Plate" }));
    const page = await screen.findByRole("region", { name: "Item price history" });
    expect(url()).toMatch(/^\/1\/market\/items\/Titan%20Plate\?/);
    expect(getMarketData).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ item: "Titan Plate", kind: "base", value: "ilvl 86+ · 6 links" }),
        "history",
    );
    expect(page.textContent).toContain("ilvl 86+ · 6 links · Body Armour · Str · Level 73");
    expect(page.textContent).not.toContain("Identified");
    expect(page.textContent).toContain("Normal, magic and rare items together");
    fireEvent.click(within(page).getByRole("link", { name: /Back to markets/ }));
    await screen.findByRole("table", { name: "Armour bases markets" });
    expect(url()).toMatch(/^\/1\/market\/armour-bases\?/);
    expect(url()).toContain("baseClass=Body+Armour");
    expect(url()).toContain("ilvl=86");
    expect(
        within(screen.getByRole("navigation", { name: "Market categories" }))
            .getByRole("link", { name: "Accessory bases" })
            .getAttribute("href"),
    ).not.toMatch(/baseClass|ilvl/);
});

it("filters Cluster Jewel bases by size and poe.ninja's item level bands", async () => {
    showMarket("/1/market/cluster-jewel-bases?league=Allflame");
    const level = await screen.findByRole("combobox", { name: "Item level" });
    expect(screen.getByRole("combobox", { name: "Type" })).toBeTruthy();
    for (const name of ["Links", "Quality", "Attributes", "Corruption"])
        expect(screen.queryByRole("combobox", { name })).toBeNull();
    fireEvent.click(level);
    expect(
        screen
            .getAllByRole("option")
            .map((option) => option.textContent)
            .slice(1),
    ).toEqual(["ilvl 1–49", "ilvl 50–67", "ilvl 68–74", "ilvl 75–83", "ilvl 84+"]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    changeControl(level, { target: { value: "84" } });
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ category: "cluster-jewel-bases", ilvl: "84" }),
            "list",
        ),
    );
});

it("redirects an old crafting base page to its market, or to the list when it is not listed", () => {
    const redirectFor = (id: string, query = "") => {
        const url = `https://example.invalid/1/market/bases/${encodeURIComponent(id)}?${query}`;
        const response = baseLoader({
            request: new Request(url),
            context,
            params: { base: id },
            pattern: "/1/market/bases/:base",
            url: new URL(url),
        });
        expect(response.status).toBe(308);
        return new URL(response.headers.get("Location")!, "https://example.invalid");
    };
    const market = redirectFor("base:twilight-regalia:86-100:6-link", "league=Allflame&days=30");
    expect(market.pathname).toBe("/1/market/items/Twilight%20Regalia");
    expect(market.searchParams.get("kind")).toBe("base");
    expect(market.searchParams.get("value")).toBe("ilvl 86+ · 6 links");
    expect(market.searchParams.get("category")).toBe("armour-bases");
    expect(market.searchParams.get("days")).toBe("30");
    const quality = redirectFor("base:twilight-regalia:86-100:any-links:q30");
    expect(quality.searchParams.get("value")).toBe("ilvl 86+ · 1–5 links · Quality 30%+");
    const unlisted = redirectFor("base:missing:86-100:6-link", "category=armour-bases");
    expect(unlisted.pathname).toBe("/1/market/armour-bases");
});

it("lists crafting bases apart from uniques without unique-only filters", async () => {
    showMarket("/1/market/armour-bases?league=Allflame");
    const table = await screen.findByRole("table", { name: "Armour bases markets" });
    const row = within(table).getByText("Titan Plate").closest("tr")!;
    expect(row.textContent).toContain("ilvl 86+ · 6 links");
    expect(row.textContent).toContain("40 chaos");
    expect(screen.queryByRole("link", { name: "Abberath's Hooves" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Identification" })).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Corruption" })).toBeNull();
    for (const name of ["Type", "Attributes", "Item level", "Links", "Quality"])
        expect(screen.getByRole("combobox", { name })).toBeTruthy();
    fireEvent.click(screen.getByRole("combobox", { name: "Attributes" }));
    expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
        "Any attributes",
        "Strength",
        "Dexterity",
        "Intelligence",
        "Str/Dex",
        "Str/Int",
        "Dex/Int",
        "Str/Dex/Int",
    ]);
    fireEvent.keyDown(screen.getByRole("listbox"), { key: "Escape" });
    changeControl(screen.getByRole("combobox", { name: "Type" }), {
        target: { value: "Helmet" },
    });
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ category: "armour-bases", baseClass: "Helmet" }),
            "list",
        ),
    );
    expect(
        within(screen.getByRole("navigation", { name: "Market categories" }))
            .getByRole("link", { name: "Armour bases" })
            .getAttribute("aria-current"),
    ).toBe("page");
    expect(getMarketData).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ category: "armour-bases" }),
        "list",
    );
});

it("filters unique equipment by its base's type and attributes, without base-only filters", async () => {
    showMarket("/1/market/armour?league=Allflame");
    await screen.findByRole("table", { name: "Unique armour markets" });
    for (const name of ["Type", "Attributes"])
        expect(screen.getByRole("combobox", { name })).toBeTruthy();
    for (const name of ["Item level", "Links", "Quality"])
        expect(screen.queryByRole("combobox", { name })).toBeNull();
    changeControl(screen.getByRole("combobox", { name: "Type" }), {
        target: { value: "Body Armour" },
    });
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ category: "armour", baseClass: "Body Armour" }),
            "list",
        ),
    );
});

it("charts a market's likely sales in the latest 6 hours, day and week", async () => {
    showMarket();
    const row = (await screen.findByRole("link", { name: "Abberath's Hooves" })).closest("tr")!;
    const sales = within(row).getByText("6h").closest("dl")!;
    expect(
        [...sales.querySelectorAll("dt")].map((term) => [
            term.textContent,
            term.nextElementSibling!.textContent,
        ]),
    ).toEqual([
        ["6h", "1"],
        ["1d", "1"],
        ["7d", "2"],
    ]);
    expect(row.textContent).toContain("2 in 7 days · 1 pending");
});

it("marks the category being loaded until its page arrives", async () => {
    showMarket();
    await screen.findByRole("table", { name: "Unique armour markets" });
    let resolve: () => void = () => {};
    vi.mocked(getMarketData).mockImplementation(
        (_db, filters) =>
            new Promise((done) => {
                resolve = () => done(marketFixture(filters));
            }),
    );
    const nav = screen.getByRole("navigation", { name: "Market categories" });
    const link = within(nav).getByRole("link", { name: "Fragments" });
    fireEvent.click(link);
    await waitFor(() => expect(link.getAttribute("aria-busy")).toBe("true"));
    expect(within(link).getByLabelText("Loading")).toBeTruthy();
    expect(link.className).toContain("text-primary");
    expect(
        within(nav).getByRole("link", { name: "Unique armour" }).getAttribute("aria-current"),
    ).toBe("page");
    resolve();
    await waitFor(() => expect(link.getAttribute("aria-current")).toBe("page"));
    expect(link.getAttribute("aria-busy")).toBeNull();
});

it("filters skill gems by tri-state level, quality and corruption toggles", async () => {
    showMarket("/1/market/gems?league=Allflame");
    const level = await screen.findByRole("group", { name: "Gem level" });
    const quality = screen.getByRole("group", { name: "Gem quality" });
    const corruption = screen.getByRole("group", { name: "Corruption" });
    expect(screen.queryByRole("combobox", { name: "Corruption" })).toBeNull();

    expect(within(level).getByRole("button", { name: "Under Max: any" })).toBeTruthy();
    fireEvent.click(within(level).getByRole("button", { name: "Max: any" }));
    fireEvent.click(within(level).getByRole("button", { name: "Over Max: any" }));
    fireEvent.click(within(level).getByRole("button", { name: "Over Max: included" }));
    fireEvent.click(within(quality).getByRole("button", { name: "20%: any" }));
    fireEvent.click(within(corruption).getByRole("button", { name: "Twice corrupted: any" }));
    fireEvent.click(within(corruption).getByRole("button", { name: "Not corrupted: any" }));
    fireEvent.click(within(corruption).getByRole("button", { name: "Not corrupted: included" }));
    fireEvent.click(screen.getByRole("button", { name: "Transfigured: any" }));
    fireEvent.click(screen.getByRole("button", { name: "Vaal: any" }));
    fireEvent.click(screen.getByRole("button", { name: "Vaal: included" }));
    expect(within(level).getByRole("button", { name: "Over Max: excluded" })).toBeTruthy();
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                category: "gems",
                gemLevel: "20,-21",
                gemQuality: "20",
                gemCorruption: "-none,twice",
                gemTransfigured: "true",
                gemVaal: "false",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("gemLevel=20%2C-21"),
    );

    fireEvent.click(within(level).getByRole("button", { name: "Max: included" }));
    fireEvent.click(within(level).getByRole("button", { name: "Max: excluded" }));
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({ gemLevel: "-21" }),
            "list",
        ),
    );

    fireEvent.click(
        within(screen.getByRole("navigation", { name: "Market categories" })).getByRole("link", {
            name: "Currency",
        }),
    );
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                category: "currency",
                gemLevel: "",
                gemQuality: "",
                gemTransfigured: "all",
                gemVaal: "all",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toMatch(
            /^\/1\/market\/currency\?/,
        ),
    );
    expect(screen.getByLabelText("Current URL").textContent).not.toContain("gemLevel");
});

it("filters maps by tri-state mod count, Atlas Drops, delirium, content and influence toggles", async () => {
    showMarket("/1/market/maps?league=Allflame");
    const mods = await screen.findByRole("group", { name: "Mods" });
    const atlasDrops = screen.getByRole("group", { name: "Atlas Drops" });
    const delirium = screen.getByRole("group", { name: "Delirium" });
    const content = screen.getByRole("group", { name: "Content" });
    const influence = screen.getByRole("group", { name: "Influence" });
    expect(screen.getByRole("combobox", { name: "Corruption" })).toBeTruthy();

    fireEvent.click(within(mods).getByRole("button", { name: "8 mods: any" }));
    fireEvent.click(within(atlasDrops).getByRole("button", { name: "80–99%: any" }));
    fireEvent.click(within(atlasDrops).getByRole("button", { name: "100–119%: any" }));
    fireEvent.click(within(delirium).getByRole("button", { name: "0%: any" }));
    fireEvent.click(within(delirium).getByRole("button", { name: "0%: included" }));
    fireEvent.click(within(content).getByRole("button", { name: "Mirage: any" }));
    fireEvent.click(within(influence).getByRole("button", { name: "Citadel: any" }));
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                category: "maps",
                mapMods: "8",
                mapAtlasDrops: "80-99,100-119",
                mapDelirium: "-0",
                mapContent: "mirage",
                mapInfluence: "citadel",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("mapMods=8"),
    );

    fireEvent.click(
        within(screen.getByRole("navigation", { name: "Market categories" })).getByRole("link", {
            name: "Currency",
        }),
    );
    await waitFor(() =>
        expect(getMarketData).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                category: "currency",
                mapMods: "",
                mapAtlasDrops: "",
                mapContent: "",
                mapInfluence: "",
            }),
            "list",
        ),
    );
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toMatch(
            /^\/1\/market\/currency\?/,
        ),
    );
    expect(screen.getByLabelText("Current URL").textContent).not.toContain("mapMods");
    expect(screen.getByLabelText("Current URL").textContent).not.toContain("mapInfluence");
});

it("keeps the filters usable while an earlier filter change loads", async () => {
    showMarket("/1/market/maps?league=Allflame");
    const mods = await screen.findByRole("group", { name: "Mods" });
    const influence = screen.getByRole("group", { name: "Influence" });
    const form = mods.closest("form")!;
    const pending: (() => void)[] = [];
    vi.mocked(getMarketData).mockImplementation(
        (_db, filters) =>
            new Promise((done) => {
                pending.push(() => done(marketFixture(filters)));
            }),
    );

    fireEvent.click(within(mods).getByRole("button", { name: "8 mods: any" }));
    await waitFor(() => expect(within(form).getByRole("status").textContent).toBe("Loading…"));
    const content = form.closest("[aria-busy='true']")!;
    // The busy content dims its direct children other than the form.
    expect(form.parentElement).toBe(content);
    for (let node: Element | null = form; node; node = node.parentElement)
        expect(node.classList.contains("pointer-events-none")).toBe(false);

    fireEvent.click(within(influence).getByRole("button", { name: "None: any" }));
    // Each filter change navigates and re-renders the whole market page, which on a busy runner
    // can pass waitFor's 1 s default.
    const slow = { timeout: 5000 };
    await waitFor(
        () =>
            expect(getMarketData).toHaveBeenLastCalledWith(
                expect.anything(),
                expect.objectContaining({ mapMods: "8", mapInfluence: "none" }),
                "list",
            ),
        slow,
    );
    for (const resolve of pending) resolve();
    await waitFor(
        () =>
            expect(screen.getByLabelText("Current URL").textContent).toContain("mapInfluence=none"),
        slow,
    );
    expect(screen.getByLabelText("Current URL").textContent).toContain("mapMods=8");
});
