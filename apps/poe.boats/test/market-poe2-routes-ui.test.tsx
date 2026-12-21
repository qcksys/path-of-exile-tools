// @vitest-environment jsdom
// biome-ignore-all lint/style/useNamingConvention: React Router fixture components use PascalCase.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRoutesStub, RouterContextProvider, useLoaderData, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { dbContext } from "~/context";
import { createDbConnection } from "~/db/client";
import { getMarketExchangeItem, getPoe2MarketExchange } from "~/db/queries/market.queries";
import type { MarketExchangeListRow } from "~/lib/market-exchange";
import { type MarketPriceTrend, marketPriceTrend } from "~/lib/market-price-change";
import Poe2MarketIndex, { loader as listLoader } from "~/routes/market/poe2";
import Poe2MarketExchangeItem, { loader as exchangeLoader } from "~/routes/market/poe2-exchange";
import Poe2Market from "~/routes/market-poe2";
import type { Poe2MarketFilters } from "~/schemas/market";
import { changeControl } from "./control-helpers";

vi.mock("~/components/app-header", () => ({ AppHeader: () => null }));
vi.mock("~/components/app-footer", () => ({ AppFooter: () => null }));
vi.mock("~/components/echart", () => ({ EChart: () => null }));
vi.mock("~/lib/auth.client", () => ({
    authClient: { useSession: () => ({ data: null, isPending: false }) },
}));
vi.mock("~/db/queries/market.queries", () => ({
    getMarketExchangeItem: vi.fn(),
    getPoe2MarketExchange: vi.fn(),
}));
const context = new RouterContextProvider();
context.set(dbContext, createDbConnection("mysql://user:pass@example.invalid/test"));

const hour = 1_792_836_000;
const divine = "Metadata/Items/Currency/CurrencyModValues";
const rune = "Metadata/Items/SoulCores/RuneFire";
const season = { league: "Rites", firstHour: hour - 86400, latestHour: hour };

/** A price trend as an exchange row's own fields, which hold its trend in divines. */
function divineTrend(trend: MarketPriceTrend) {
    return {
        hourly: trend.hourly,
        sixHourly: trend.sixHourly,
        history: trend.daily,
        change24h: trend.change24h,
        change3d: trend.change3d,
        change: trend.change7d,
    };
}

// 800 exalted at 400 exalted per divine.
const runeRow: MarketExchangeListRow = {
    itemId: rune,
    name: "Desert Rune",
    category: "runes",
    price: 800 / 400,
    via: { itemId: divine, name: "Divine Orb" },
    hour,
    current: true,
    volume: 12_000 / 400,
    ...divineTrend(
        marketPriceTrend(Array<number>(72).fill(2), [1.5, null, null, null, null, null, 2]),
    ),
    pair: { quoteId: divine, name: "Divine Orb", rate: 2 },
    recentVolume: { hourly: Array<number>(24).fill(1), daily: Array<number>(7).fill(30) },
};
/** An item page's own item also has its trend in the other price currencies. */
const runeItem = {
    ...runeRow,
    currencyTrends: {
        exalted: {
            hourly: Array<number | null>(24).fill(800),
            sixHourly: Array<number>(12).fill(800),
            daily: [600, null, null, null, null, null, 800],
            change24h: 0,
            change3d: null,
            change7d: 1 / 3,
        },
    },
};
const priceRates = { divine: 1, exalted: 400, chaos: 1600, annul: 20 };

function exchangeFixture(filters: Poe2MarketFilters) {
    const league = filters.league || season.league;
    return {
        filters: { ...filters, league },
        seasons: [season],
        season,
        unit: "divine" as const,
        priceRates,
        orbRates: {
            hour,
            rates: [
                { from: "annul" as const, to: "divine" as const, rate: 1 / 4000 },
                { from: "divine" as const, to: "annul" as const, rate: 4000 },
                { from: "exalted" as const, to: "divine" as const, rate: 1 / 160.579 },
                { from: "divine" as const, to: "exalted" as const, rate: 160.579 },
            ],
        },
        rows: filters.category === "runes" ? [runeRow] : [],
        uniqueItems: [],
    };
}

beforeEach(() => {
    vi.mocked(getPoe2MarketExchange).mockImplementation(async (_db, filters) =>
        exchangeFixture(filters),
    );
    vi.mocked(getMarketExchangeItem).mockImplementation(async (_db, input) => ({
        realm: input.realm,
        league: input.league || season.league,
        seasons: [season],
        latestHour: hour,
        historyStart: hour - Number(input.days) * 86400 + 3600,
        unit: "divine",
        item: input.itemId === rune ? runeItem : null,
        priceRates,
        history: {
            prices: [
                {
                    hour,
                    price: 800 / 400,
                    currencyRates: { exalted: 1 / 400, chaos: 1 / 1600, annul: 1 / 20 },
                    low: 760 / 400,
                    high: 840 / 400,
                    p25: 780 / 400,
                    p75: 820 / 400,
                    via: divine,
                    units: 30,
                },
            ],
            pairs: [
                {
                    quoteId: divine,
                    name: "Divine Orb",
                    hours: [
                        { hour, rate: 2, low: 1.9, high: 2.1, p25: 1.95, p75: 2.05, units: 30 },
                    ],
                    lowVolume: false,
                    divine: 2,
                },
            ],
        },
    }));
});
afterEach(() => {
    cleanup();
    vi.clearAllMocks();
});

function showMarket(path: string) {
    const Routes = createRoutesStub([
        {
            path: "/2/market",
            Component: () => (
                <>
                    <Poe2Market />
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
                            pattern: "/2/market/:category?",
                            url: new URL(request.url),
                        }),
                    Component: () => <Poe2MarketIndex loaderData={useLoaderData()} />,
                },
                {
                    path: "exchange/*",
                    loader: ({ request, params }) =>
                        exchangeLoader({
                            request,
                            context,
                            params: { "*": params["*"]! },
                            pattern: "/2/market/exchange/*",
                            url: new URL(request.url),
                        }),
                    Component: () => <Poe2MarketExchangeItem loaderData={useLoaderData()} />,
                },
            ],
        },
    ]);
    return render(<Routes initialEntries={[path]} />);
}

it("renders the first 20 exchange rows and filters across the full set", async () => {
    vi.mocked(getPoe2MarketExchange).mockImplementationOnce(async (_db, filters) => ({
        ...exchangeFixture(filters),
        rows: Array.from({ length: 23 }, (_, i) => ({
            ...runeRow,
            name: `Rune ${i}`,
            itemId: `rune-${i}`,
        })),
    }));
    showMarket("/2/market/runes?league=Rites");
    const table = await screen.findByRole("table", { name: "Runes exchange" });
    const rows = () => table.querySelectorAll("tbody tr");
    expect(rows()).toHaveLength(20);
    expect(rows()[0]?.querySelectorAll('dl svg[width="56"] path')).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Show all 23" }));
    expect(rows()).toHaveLength(23);
    fireEvent.click(screen.getByRole("button", { name: "Show top 20" }));
    fireEvent.change(within(table).getByLabelText("Filter Item"), { target: { value: "Rune 22" } });
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0]?.textContent).toContain("Rune 22");
});

it("shows inverse ratios below one and keeps missing pairs separate from filtered items", async () => {
    showMarket("/2/market/currency?league=Rites&q=unlisted");
    const table = await screen.findByRole("table", { name: "Orb exchange rates" });
    expect(table.querySelectorAll("thead [data-item-art]")).toHaveLength(4);
    const row = (label: string) =>
        within(table).getByRole("rowheader", { name: label }).closest("tr")!;
    expect(row("Annul").cells[3]?.textContent).toBe("1/4,000");
    expect(row("Divine").cells[4]?.textContent).toBe("4,000");
    expect(row("Exalt").cells[3]?.textContent).toBe("1/160.6");
    expect(row("Divine").cells[2]?.textContent).toBe("160.6");
    expect(row("Chaos").cells[1]?.textContent).toBe("1");
    expect(row("Chaos").cells[2]?.textContent).toBe("—");
});

it("shows sub-Divine PoE 2 prices and trend ranges as inverse ratios", async () => {
    vi.mocked(getPoe2MarketExchange).mockImplementationOnce(async (_db, filters) => ({
        ...exchangeFixture(filters),
        rows: [
            {
                ...runeRow,
                price: 100 / 400,
                ...divineTrend(marketPriceTrend([0.1, 0.25], [0.1, 0.25])),
                pair: { quoteId: divine, name: "Divine Orb", rate: 0.25 },
            },
        ],
    }));
    showMarket("/2/market/runes?league=Rites");
    const row = (await screen.findByRole("link", { name: "Desert Rune" })).closest("tr")!;
    expect(row.cells[1]?.querySelector("p")?.textContent).toBe("4 per divine");
    expect(within(row).getByTitle("1/4 Divine Orb per Desert Rune")).toBeTruthy();
    expect(within(row).getAllByTitle(/Low 1\/10 · High 1\/4/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Adaptive" }));
    expect(row.cells[1]?.querySelector("p")?.textContent).toBe("100 exalted≈ 4 per divine");
});

it("reapplies the current sort and signed bounds when switching price change periods", async () => {
    vi.mocked(getPoe2MarketExchange).mockImplementationOnce(async (_db, filters) => ({
        ...exchangeFixture(filters),
        rows: [
            {
                ...runeRow,
                name: "Unknown",
                itemId: "unknown",
                ...divineTrend(marketPriceTrend([], [])),
            },
            runeRow,
            {
                ...runeRow,
                name: "Rising",
                itemId: "rising",
                ...divineTrend(marketPriceTrend([1, ...Array<number>(23).fill(4), 2], [4, 2])),
            },
        ],
    }));
    showMarket("/2/market/runes?league=Rites");
    const table = await screen.findByRole("table", { name: "Runes exchange" });
    const items = () =>
        within(table)
            .queryAllByRole("link")
            .map((a) => a.textContent);
    fireEvent.click(within(table).getByRole("button", { name: /Change % · 3d/ }));
    expect(items()).toEqual(["Rising", "Desert Rune", "Unknown"]);
    const period = within(screen.getByRole("group", { name: "Price change period" }));
    fireEvent.click(period.getByRole("button", { name: "24h" }));
    expect(items()).toEqual(["Desert Rune", "Rising", "Unknown"]);
    fireEvent.change(within(table).getByLabelText("Maximum Change % · 24h"), {
        target: { value: "-25" },
    });
    await waitFor(() => expect(items()).toEqual(["Rising"]));
    fireEvent.click(period.getByRole("button", { name: "3d" }));
    expect(items()).toEqual([]);
    fireEvent.click(period.getByRole("button", { name: "7d" }));
    expect(items()).toEqual(["Rising"]);
});

it("lists a category's exchange items valued in fractional Divines, in every PoE 2 price currency", async () => {
    showMarket("/2/market/runes?league=Rites");
    const table = await screen.findByRole("table", { name: "Runes exchange" });
    expect(screen.queryByRole("table", { name: "Orb exchange rates" })).toBeNull();
    const row = within(table).getByRole("link", { name: "Desert Rune" }).closest("tr")!;
    const value = () => row.cells[1]!.querySelector("p")!.textContent;
    expect(value()).toBe("2 divine");
    fireEvent.click(screen.getByRole("button", { name: "Adaptive" }));
    expect(value()).toBe("2 divine≈ 800 exalted");
    expect(row.cells[1]!.textContent).toContain("via Divine Orb");
    fireEvent.click(screen.getByRole("button", { name: "Exalted Orb" }));
    expect(value()).toBe("800 exalted");
    // The change column stays in divines whatever the value display.
    expect(screen.getByRole("group", { name: "Price change period" }).textContent).toContain(
        "Sort and filter change in Divine Orbs over",
    );
    expect(row.cells[2]!.innerHTML).toContain("Low 1.5 ");
    fireEvent.click(screen.getByRole("button", { name: "Chaos Orb" }));
    expect(value()).toBe("3,200 chaos");
    fireEvent.click(screen.getByRole("button", { name: "Orb of Annulment" }));
    expect(value()).toBe("40 annul");
    expect(screen.getByRole("link", { name: "Runes" }).getAttribute("aria-current")).toBe("page");
    expect(getPoe2MarketExchange).toHaveBeenLastCalledWith(expect.anything(), {
        league: "Rites",
        q: "",
        days: "7",
        category: "runes",
    });
});

it.each([
    [0.172, "5.81 per divine"],
    [0.7244, "0.72 divine"],
] as const)("shows a %s Divine price in trading units", async (amount, expected) => {
    vi.mocked(getPoe2MarketExchange).mockImplementation(async (_db, filters) => ({
        ...exchangeFixture(filters),
        rows: [{ ...runeRow, price: amount }],
    }));
    showMarket("/2/market/runes?league=Rites");
    const row = (await screen.findByRole("link", { name: "Desert Rune" })).closest("tr")!;
    expect(row.cells[1]?.querySelector("p")?.textContent).toBe(expected);
});

it("says when a category has no exchange items", async () => {
    showMarket("/2/market/breach?league=Rites");
    const section = await screen.findByRole("region", { name: "Breach" });
    expect(within(section).getByRole("status").textContent).toContain("No exchange items match");
});

it("opens a PoE 2 exchange item's page and returns to its category", async () => {
    showMarket("/2/market/runes?league=Rites&days=30");
    const table = await screen.findByRole("table", { name: "Runes exchange" });
    fireEvent.click(within(table).getByRole("link", { name: "Desert Rune" }));
    const page = await screen.findByRole("region", { name: "Exchange item" });
    expect(screen.getByLabelText("Current URL").textContent).toMatch(
        /^\/2\/market\/exchange\/SoulCores\/RuneFire\?.*category=runes/,
    );
    expect(getMarketExchangeItem).toHaveBeenLastCalledWith(expect.anything(), {
        realm: "poe2",
        league: "Rites",
        days: "30",
        itemId: rune,
    });
    expect(page.textContent).toContain("Runes · Rites · Currency exchange");
    expect(page.textContent).toContain("Value traded, averaged over 7 days");
    // PoE 2 has one realm, so the page offers only its season and period.
    expect(screen.queryByRole("combobox", { name: "Realm" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Season" })).toBeTruthy();
    changeControl(screen.getByRole("combobox", { name: "Period" }), { target: { value: "90" } });
    await waitFor(() =>
        expect(screen.getByLabelText("Current URL").textContent).toContain("days=90"),
    );
    expect(getMarketExchangeItem).toHaveBeenLastCalledWith(expect.anything(), {
        realm: "poe2",
        league: "Rites",
        days: "90",
        itemId: rune,
    });
    expect(screen.getByLabelText("Current URL").textContent).toContain("category=runes");
    expect(within(page).getByRole("button", { name: "Divine value" })).toBeTruthy();
    expect(within(page).getByText("Value source").closest("tr")?.cells[2]?.textContent).toBe("2");
    const currency = within(page).getByRole("combobox", { name: "Chart currency" });
    changeControl(currency, { target: { value: "chaos" } });
    expect(
        within(page).getByRole("button", { name: "Chaos value" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(page.textContent).toContain("3,200 chaos");
    expect(page.textContent).not.toContain("six-hour blocks");
    fireEvent.click(within(page).getByRole("link", { name: /Back to markets/ }));
    await screen.findByRole("table", { name: "Runes exchange" });
    expect(screen.getByLabelText("Current URL").textContent).toMatch(/^\/2\/market\/runes\?/);
});

it("redirects the bare market path and category queries to a category path", async () => {
    for (const url of [
        "https://example.invalid/2/market?league=Rites",
        "https://example.invalid/2/market?league=Rites&category=currency",
    ]) {
        const response = await listLoader({
            request: new Request(url),
            context,
            params: {},
            pattern: "/2/market/:category?",
            url: new URL(url),
        });
        if (!(response instanceof Response)) throw new Error("Expected redirect");
        expect(response.status).toBe(308);
        expect(response.headers.get("Location")).toBe("/2/market/currency?league=Rites&days=7&q=");
    }
    expect(getPoe2MarketExchange).not.toHaveBeenCalled();
});

it("rejects unknown categories and items outside the exchange catalogue", async () => {
    await expect(
        listLoader({
            request: new Request("https://example.invalid/2/market/weapons"),
            context,
            params: { category: "weapons" },
            pattern: "/2/market/:category?",
            url: new URL("https://example.invalid/2/market/weapons"),
        }),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
        exchangeLoader({
            request: new Request("https://example.invalid/2/market/exchange/Unknown"),
            context,
            params: { "*": "Unknown" },
            pattern: "/2/market/exchange/*",
            url: new URL("https://example.invalid/2/market/exchange/Unknown"),
        }),
    ).rejects.toMatchObject({ status: 404 });
});
