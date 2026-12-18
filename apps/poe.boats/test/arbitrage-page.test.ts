// @vitest-environment jsdom
// biome-ignore-all lint/style/useNamingConvention: React component exports and route configuration use PascalCase.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { createRoutesStub, type ShouldRevalidateFunctionArgs, useSearchParams } from "react-router";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ArbitragePage } from "~/components/arbitrage/arbitrage-page";
import { getVendorRecipes } from "~/data/vendor-recipes";
import { shouldRevalidateArbitrage } from "~/lib/arbitrage-volume-filters";
import { exchangeRouteOptions, findExchangeRoutes } from "~/lib/exchange-routes";
import type { ArbitrageMarketData } from "~/services/arbitrage.server";
import type { ClusterRecipeMarketData } from "~/services/cluster-recipe.server";
import type { ForbiddenIdentifyMarketData } from "~/services/forbidden-identify.server";
import { byText } from "./control-helpers";

afterEach(cleanup);

const data: ArbitrageMarketData = {
    game: "1",
    league: "Standard",
    leagues: ["Standard"],
    error: null,
    recipes: getVendorRecipes("1").slice(0, 2),
    snapshot: {
        game: "1",
        league: "Standard",
        fetchedAt: "2026-10-02T00:00:00.000Z",
        quotes: {
            "clear-oil": { value: 1, latestValue: 0.8, units24h: 33 },
            "sepia-oil": { value: 5, units24h: 7 },
            "amber-oil": { value: 10, units24h: 1 },
        },
        unavailableCategories: [],
    },
};

function showPage(market = data, search = "") {
    const Component = () => createElement(ArbitragePage, { data: market });
    const Routes = createRoutesStub([{ path: "/1/arbitrage", Component }]);
    return render(createElement(Routes, { initialEntries: [`/1/arbitrage${search}`] }));
}

describe("arbitrage page", () => {
    it("switches between PoE 2 recipes, round trips and direct comparisons", async () => {
        const market: ArbitrageMarketData = {
            ...data,
            game: "2",
            recipes: getVendorRecipes("2"),
            snapshot: { ...data.snapshot!, game: "2", quotes: {} },
        };
        const Component = () => {
            const [params] = useSearchParams();
            const options = exchangeRouteOptions.parse(Object.fromEntries(params));
            const ex = "Metadata/Items/Currency/CurrencyAddModToRare";
            const chaos = "Metadata/Items/Currency/CurrencyRerollRare";
            const iron = "Metadata/Items/Currency/ConquerorsReforgeWeaponLow";
            const result = findExchangeRoutes(
                [
                    {
                        marketId: `${ex}|${chaos}`,
                        hours: [[3600, 1000, 2000, null, null, null, null]],
                    },
                    {
                        marketId: `${chaos}|${iron}`,
                        hours: [[3600, 2000, 1000, null, null, null, null]],
                    },
                    {
                        marketId: `${iron}|${ex}`,
                        hours: [[3600, 1000, 1500, null, null, null, null]],
                    },
                ],
                3600,
                options,
                (id) => (id === ex ? "Exalted Orb" : id === chaos ? "Chaos Orb" : "Crimson Iron"),
            );
            return createElement(ArbitragePage, {
                data: market,
                exchange:
                    params.get("tab") === "exchange"
                        ? {
                              options,
                              invalid: false,
                              result: {
                                  league: "Standard",
                                  ...result,
                                  orbRates: {
                                      hour: 3600,
                                      rates: [{ from: "exalted", to: "chaos", rate: 2 }],
                                  },
                              },
                          }
                        : null,
            });
        };
        const Routes = createRoutesStub([{ path: "/2/arbitrage", Component }]);
        render(createElement(Routes, { initialEntries: ["/2/arbitrage?minWins=1&buffer=0"] }));
        fireEvent.click(screen.getByRole("tab", { name: /Currency exchange/ }));
        expect(await screen.findByText("+50")).toBeTruthy();
        const rates = screen.getByRole("table", { name: "Orb exchange rates" });
        expect(within(rates).getByRole("cell", { name: "2" })).toBeTruthy();
        fireEvent.click(screen.getByText(/Trade details · 1\/6/));
        expect(await screen.findByText(/150 Exalted Orb · \+50 gain/)).toBeTruthy();
        expect(screen.getAllByText("No quote")).toHaveLength(5);
        fireEvent.change(screen.getByLabelText("Test buffer %"), { target: { value: "1" } });
        expect(screen.getByText(/145 Exalted Orb · \+45 gain/)).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Test rates"), { target: { value: "adverse" } });
        expect(screen.getByText("Missing range")).toBeTruthy();
        expect(screen.getByRole("link", { name: /Crimson Iron/ }).getAttribute("href")).toContain(
            "league=Standard",
        );
        fireEvent.change(screen.getByLabelText("Strategy"), { target: { value: "compare" } });
        fireEvent.click(screen.getByRole("button", { name: "Find routes" }));
        expect(await screen.findByText("+34")).toBeTruthy();
        expect(screen.getByRole("columnheader", { name: "Direct" })).toBeTruthy();
        fireEvent.click(screen.getByRole("tab", { name: /Upgrades/ }));
        expect(await screen.findByText("Market filters")).toBeTruthy();
        expect(screen.queryByRole("table", { name: "Orb exchange rates" })).toBeNull();
    });
    it("reuses loaded prices for volume edits and reloads on a league change or refresh", () => {
        const currentUrl = new URL("https://example.invalid/2/arbitrage?league=Standard");
        const check = (search: string) =>
            shouldRevalidateArbitrage({
                currentUrl,
                nextUrl: new URL(search, currentUrl),
                currentParams: {},
                nextParams: {},
                defaultShouldRevalidate: true,
            } satisfies ShouldRevalidateFunctionArgs);
        expect(check("?league=Standard&minimumInputUnits24h=30&minimumOutputUnits24h=4")).toBe(
            false,
        );
        expect(check("?league=Hardcore&minimumInputUnits24h=30")).toBe(true);
        expect(check(currentUrl.search)).toBe(true);
    });
    it("displays recipe quantities, estimates and trade links", () => {
        showPage();
        expect(screen.getByText("1 opportunity")).toBeTruthy();
        expect(screen.getByRole("tab", { name: "Upgrades Best ROI 66.7%" })).toBeTruthy();
        expect(screen.getByText("33 inputs traded in 24h")).toBeTruthy();
        expect(screen.getByText("7 outputs traded in 24h")).toBeTruthy();
        // The 24-hour price sets the estimates; the latest hour's is shown beside it.
        expect(screen.getByText(byText("1 chaos / item over 24h, before buffer"))).toBeTruthy();
        expect(screen.getByText(byText("0.8 chaos / item last hour"))).toBeTruthy();
        expect(screen.getByText("Not traded in the last hour")).toBeTruthy();
        expect(screen.getByRole("link", { name: "3 × Clear Oil → 1 × Sepia Oil" })).toBeTruthy();
        expect(screen.getByText(byText("2 chaos"))).toBeTruthy();
        expect(screen.getByRole("link", { name: "Buy Clear Oil" }).getAttribute("href")).toContain(
            "/trade/exchange/Standard",
        );
    });

    it("links recipe items to their market pages and keeps the recipe source", () => {
        const markets = {
            "clear-oil": "/1/market/exchange/Currency/Mushrune1?league=Standard",
            "sepia-oil": "/1/market/exchange/Currency/Mushrune2?league=Standard",
        };
        showPage({ ...data, snapshot: { ...data.snapshot!, markets } });
        // Each item link is named by its own text, as the browser test finds a recipe's input.
        expect(screen.getByRole("link", { name: "3 × Clear Oil" }).getAttribute("href")).toBe(
            markets["clear-oil"],
        );
        expect(screen.getByRole("link", { name: "1 × Sepia Oil" }).getAttribute("href")).toBe(
            markets["sepia-oil"],
        );
        expect(screen.getByRole("link", { name: "Recipe source" }).getAttribute("href")).toBe(
            data.recipes[0]!.source,
        );
    });

    it("recalculates when the buffer changes and can show losses", () => {
        showPage();
        fireEvent.change(screen.getByLabelText("Price buffer (%)"), { target: { value: "30" } });
        expect(screen.getByText("No recipes meet these filters")).toBeTruthy();
        fireEvent.click(
            screen.getByRole("checkbox", { name: "Show all priced recipes, including losses" }),
        );
        expect(screen.getByText("2 priced recipes")).toBeTruthy();
    });

    it("shows each type's best volume-backed return even when another type is selected", () => {
        const currency = getVendorRecipes("1").find(({ category }) => category === "currency")!;
        const essence = getVendorRecipes("1").find(({ category }) => category === "essences")!;
        showPage({
            ...data,
            recipes: [...data.recipes, currency, essence],
            snapshot: {
                ...data.snapshot!,
                quotes: {
                    ...data.snapshot!.quotes,
                    [currency.input.id]: { value: 1, units24h: 9 },
                    [currency.output.id]: { value: 6, units24h: 1 },
                    [essence.input.id]: { value: 1, units24h: 2 },
                    [essence.output.id]: { value: 100, units24h: 8 },
                },
            },
        });
        expect(screen.getByRole("tab", { name: "Upgrades Best ROI 66.7%" })).toBeTruthy();
        fireEvent.click(screen.getByRole("tab", { name: "Currency exchanges Best ROI 100%" }));
        expect(
            screen.getByRole("link", { name: "3 × Scroll of Wisdom → 1 × Portal Scroll" }),
        ).toBeTruthy();
        expect(screen.queryByRole("link", { name: /3 × Clear Oil/ })).toBeNull();
        fireEvent.click(screen.getByRole("tab", { name: /^Item recipes/ }));
        fireEvent.change(screen.getByLabelText("Total cost of 5 inputs (chaos)"), {
            target: { value: "5" },
        });
        fireEvent.change(screen.getByLabelText("Estimated output sale price (chaos)"), {
            target: { value: "10" },
        });
        expect(screen.getByRole("tab", { name: "Item recipes Scenario ROI 100%" })).toBeTruthy();
    });

    it("lists currency divination card sets worth more than their cards in their own tab", () => {
        const cards = getVendorRecipes("1").filter(({ category }) => category === "cards");
        const wrath = cards.find(({ input }) => input.name === "The Wrath")!;
        const rain = cards.find(({ input }) => input.name === "Rain of Chaos")!;
        showPage({
            ...data,
            recipes: [...data.recipes, wrath, rain],
            snapshot: {
                ...data.snapshot!,
                quotes: {
                    ...data.snapshot!.quotes,
                    "the-wrath": { value: 1, units24h: 80 },
                    "rain-of-chaos": { value: 0.5, units24h: 400 },
                    chaos: { value: 1, units24h: 10_000 },
                },
            },
        });
        expect(screen.queryByRole("link", { name: /8 × The Wrath/ })).toBeNull();
        fireEvent.click(
            screen.getByRole("tab", { name: "Currency divination cards Best ROI 25%" }),
        );
        expect(screen.getByText("1 opportunity")).toBeTruthy();
        expect(screen.getByRole("link", { name: "8 × The Wrath → 10 × Chaos Orb" })).toBeTruthy();
        expect(screen.queryByRole("link", { name: /Rain of Chaos/ })).toBeNull();
        expect(screen.queryByRole("link", { name: /3 × Clear Oil/ })).toBeNull();
    });

    it("ignores a cleared minimum profit when all recipes are requested", () => {
        showPage();
        fireEvent.change(screen.getByLabelText("Minimum profit (chaos)"), {
            target: { value: "" },
        });
        fireEvent.click(
            screen.getByRole("checkbox", { name: "Show all priced recipes, including losses" }),
        );
        expect(screen.getByText("2 priced recipes")).toBeTruthy();
        expect(screen.queryByText("Check the filters")).toBeNull();
        expect(screen.getByRole("button", { name: "Filters (1)" })).toBeTruthy();
    });

    it("does not show invalid calculations", () => {
        showPage();
        fireEvent.change(screen.getByLabelText("Price buffer (%)"), { target: { value: "100" } });
        expect(screen.getByText("Check the filters")).toBeTruthy();
        expect(screen.queryByRole("table")).toBeNull();
    });

    it("loads both volume minimums from the URL and updates results as they change", async () => {
        showPage(data, "?minimumInputUnits24h=33&minimumOutputUnits24h=7");
        const inputs = screen.getByRole("spinbutton", { name: "Minimum inputs traded" });
        const outputs = screen.getByRole("spinbutton", { name: "Minimum outputs traded" });
        expect(inputs).toHaveProperty("value", "33");
        expect(outputs).toHaveProperty("value", "7");
        expect(screen.getByText("1 opportunity")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Filters (2)" })).toBeTruthy();
        fireEvent.change(outputs, { target: { value: "8" } });
        expect(await screen.findByText("No recipes meet these filters")).toBeTruthy();
        fireEvent.change(outputs, { target: { value: "" } });
        expect(await screen.findByText("1 opportunity")).toBeTruthy();
        fireEvent.change(inputs, { target: { value: "0.5" } });
        expect(await screen.findByText("Check the filters")).toBeTruthy();
        expect(inputs.getAttribute("aria-invalid")).toBe("true");
    });

    it("makes missing prices visible without implying zero input cost", () => {
        showPage({ ...data, snapshot: { ...data.snapshot!, quotes: {} } });
        expect(screen.getByText("No fully priced recipes")).toBeTruthy();
        expect(screen.getByText("0 recipes priced · 2 missing prices")).toBeTruthy();
        expect(
            screen.getByRole("region", { name: "Arbitrage results" }).querySelector("time"),
        ).toBeNull();
    });

    it("keeps the league controls available when the provider fails", () => {
        showPage({ ...data, snapshot: null, error: "Please retry shortly." });
        expect(screen.getByText("Market data unavailable")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Load prices" })).toBeTruthy();
        fireEvent.click(screen.getByRole("tab", { name: "Item recipes Enter prices for ROI" }));
        expect(screen.getByLabelText("Recipe to evaluate")).toBeTruthy();
    });
});

describe("cluster jewel recipe calculator", () => {
    const clusterRecipe: ClusterRecipeMarketData = {
        leagues: ["Standard"],
        league: "Standard",
        itemLevel: 84,
        error: null,
        snapshot: {
            league: "Standard",
            band: { min: 84, max: 100 },
            fetchedAt: "2026-11-17T03:00:00.000Z",
            divine: 200,
            quotes: {
                "affliction_minion_damage:12": { value: 850, listingCount: 41 },
                "affliction_wand_damage:8": { value: 2, listingCount: 30, input: 2 },
            },
        },
    };
    function showCluster(market = clusterRecipe) {
        const Component = () => createElement(ArbitragePage, { data, clusterRecipe: market });
        const Routes = createRoutesStub([{ path: "/1/arbitrage", Component }]);
        const view = render(createElement(Routes, { initialEntries: ["/1/arbitrage"] }));
        fireEvent.click(screen.getByRole("tab", { name: /Cluster Jewel rerolls/ }));
        return view;
    }

    it("shows each size's expected value, unpriced outcomes counting as nothing", () => {
        showCluster();
        const table = within(screen.getByRole("table", { name: "Cluster Jewel recipe estimates" }));
        const large = within(table.getByText("Large Cluster Jewel").closest("tr")!);
        // (850 + 2) / 85 outcomes, against five 2 chaos inputs.
        expect(large.getByText("2 of 85 outcomes priced")).toBeTruthy();
        expect(large.getByText(byText("10.02 chaos"))).toBeTruthy();
        expect(large.getByText(byText("10 chaos for 5 × 2 chaos"))).toBeTruthy();
        expect(
            within(table.getByText("Small Cluster Jewel").closest("tr")!).getByText(
                "0 of 28 outcomes priced",
            ),
        ).toBeTruthy();
        const cheapest = large.getByRole("link", { name: /^Wand Attacks .* · 8 passives$/ });
        expect(new URL(cheapest.getAttribute("href")!, "https://poe.boats").pathname).toBe(
            "/1/market/items/Large%20Cluster%20Jewel",
        );
        const outcomes = within(
            screen.getByRole("table", { name: "Large Cluster Jewel outcomes" }),
        );
        // Outcomes sort by ask, so the priced 12-passive market comes before the other counts.
        const minion = new URL(
            outcomes
                .getAllByRole("link", { name: "Minions deal 10% increased Damage" })[0]!
                .getAttribute("href")!,
            "https://poe.boats",
        );
        expect(minion.searchParams.get("value")).toBe(
            "Minions deal 10% increased Damage · 12 passives · ilvl 84+",
        );
        expect(minion.searchParams.get("league")).toBe("Standard");
        // 850 chaos at 200 chaos per divine.
        expect(outcomes.getByText(byText("4.25 divine"))).toBeTruthy();
        expect(outcomes.getByText(byText("1/100 divine"))).toBeTruthy();
        // Both forms carry the other's parameter, so changing one keeps the other.
        expect(document.querySelector<HTMLInputElement>('input[name="clusterIlvl"]')?.value).toBe(
            "84",
        );
    });

    it("recalculates with the buffer and refuses an invalid one", () => {
        showCluster();
        fireEvent.change(screen.getByLabelText("Cluster recipe buffer (%)"), {
            target: { value: "10" },
        });
        expect(
            screen.getByRole("tab", { name: /Cluster Jewel rerolls Best expected ROI -18%/ }),
        ).toBeTruthy();
        expect(screen.getByText(byText("9.021 chaos"))).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Cluster recipe buffer (%)"), {
            target: { value: "100" },
        });
        expect(screen.queryByRole("table", { name: "Cluster Jewel recipe estimates" })).toBeNull();
    });

    it("explains when no Cluster Jewel ask was captured", () => {
        showCluster({
            ...clusterRecipe,
            snapshot: { ...clusterRecipe.snapshot!, fetchedAt: null, quotes: {} },
            error: "No Cluster Jewel asks were captured in this league within the last 24 hours.",
        });
        expect(screen.getByText("Cluster Jewel prices unavailable")).toBeTruthy();
        expect(screen.queryByRole("table", { name: "Cluster Jewel recipe estimates" })).toBeNull();
    });
});

describe("Forbidden jewel identify calculator", () => {
    const forbiddenIdentify: ForbiddenIdentifyMarketData = {
        leagues: ["Standard"],
        league: "Standard",
        error: null,
        snapshot: {
            league: "Standard",
            fetchedAt: "2026-12-09T09:00:00.000Z",
            divine: 200,
            jewels: {
                "Forbidden Flame": {
                    unidentified: { "ilvl 86-": { value: 10, listingCount: 20, input: 12 } },
                    identified: { Deadeye: { value: 2520, listingCount: 4 } },
                },
                "Forbidden Flesh": { unidentified: {}, identified: {} },
            },
        },
    };
    function showForbidden(market = forbiddenIdentify) {
        const Component = () => createElement(ArbitragePage, { data, forbiddenIdentify: market });
        const Routes = createRoutesStub([{ path: "/1/arbitrage", Component }]);
        const view = render(createElement(Routes, { initialEntries: ["/1/arbitrage"] }));
        fireEvent.click(screen.getByRole("tab", { name: /Forbidden jewel identify/ }));
        return view;
    }

    it("shows each unidentified market's expected value against its price", () => {
        showForbidden();
        // Deadeye is one of the Scion's 18 notables: 2520 / 7 / 18 = 20 chaos against 12.
        expect(
            screen.getByRole("tab", { name: /Forbidden jewel identify Best expected ROI 66.7%/ }),
        ).toBeTruthy();
        const table = within(
            screen.getByRole("table", { name: "Forbidden jewel identify estimates" }),
        );
        const [normal] = table.getAllByText("Searing Exarch · ilvl 86-");
        const row = within(normal!.closest("tr")!);
        expect(row.getByText(byText("12 chaos"))).toBeTruthy();
        expect(row.getByText("Lower quartile of 20 listings")).toBeTruthy();
        expect(row.getByText(byText("20 chaos"))).toBeTruthy();
        expect(row.getByText(byText("1/10 divine"))).toBeTruthy();
        expect(row.getByText(byText("8 chaos"))).toBeTruthy();
        expect(row.getByText("1 of 158 notables priced (0.79% of rolls)")).toBeTruthy();
        const unidentified = new URL(
            row.getByRole("link", { name: "Forbidden Flame" }).getAttribute("href")!,
            "https://poe.boats",
        );
        expect(unidentified.searchParams.get("value")).toBe("ilvl 86-");
        expect(
            within(table.getByText("Uber Eater of Worlds · ilvl 87+").closest("tr")!).getByText(
                "No ask",
            ),
        ).toBeTruthy();
        const notables = within(
            screen.getByRole("table", { name: "Forbidden Flame (Searing Exarch) notables" }),
        );
        const deadeye = notables.getByRole("link", { name: "Deadeye" });
        expect(new URL(deadeye.getAttribute("href")!, "https://poe.boats").pathname).toBe(
            "/1/market/items/Forbidden%20Flame",
        );
        // 2520 chaos at 200 chaos per divine.
        expect(notables.getByText(byText("12.6 divine"))).toBeTruthy();
        expect(
            within(
                screen.getByRole("table", {
                    name: "Forbidden Flame (Uber Searing Exarch) notables",
                }),
            ).getAllByText("Uber only"),
        ).toHaveLength(7);
    });

    it("recalculates with the buffer and refuses an invalid one", () => {
        showForbidden();
        fireEvent.change(screen.getByLabelText("Forbidden jewel buffer (%)"), {
            target: { value: "10" },
        });
        // 20 × 0.9 = 18 against 12 × 1.1 = 13.2.
        expect(
            screen.getByRole("tab", { name: /Forbidden jewel identify Best expected ROI 36.4%/ }),
        ).toBeTruthy();
        fireEvent.change(screen.getByLabelText("Forbidden jewel buffer (%)"), {
            target: { value: "100" },
        });
        expect(
            screen.queryByRole("table", { name: "Forbidden jewel identify estimates" }),
        ).toBeNull();
    });

    it("explains when no Forbidden jewel ask was captured", () => {
        showForbidden({
            ...forbiddenIdentify,
            snapshot: {
                ...forbiddenIdentify.snapshot!,
                fetchedAt: null,
                jewels: {
                    "Forbidden Flame": { unidentified: {}, identified: {} },
                    "Forbidden Flesh": { unidentified: {}, identified: {} },
                },
            },
            error: "No Forbidden jewel asks were captured in this league within the last 24 hours.",
        });
        expect(screen.getByText("Forbidden jewel prices unavailable")).toBeTruthy();
        expect(
            screen.queryByRole("table", { name: "Forbidden jewel identify estimates" }),
        ).toBeNull();
    });
});
