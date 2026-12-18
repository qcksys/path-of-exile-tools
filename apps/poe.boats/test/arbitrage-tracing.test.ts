import { drizzle } from "drizzle-orm/mysql-proxy";
import { RouterContextProvider } from "react-router";
import { expect, it, vi } from "vite-plus/test";
import type { TDatabase } from "~/db/client";
import { createTraceRecorder } from "./trace-recorder";

it("attributes concurrent arbitrage reads to the vendor and Cluster Jewel branches", async () => {
    const { tracing, spans } = createTraceRecorder();
    vi.doMock("cloudflare:workers", () => ({ env: { LOG_LEVEL: "silent" }, tracing }));
    const { loadArbitrageMarket } = await import("~/services/arbitrage.server");
    const { loadClusterRecipeMarket } = await import("~/services/cluster-recipe.server");
    const hour = Date.UTC(2026, 10, 25) / 1000;
    const db = drizzle(async (sql) => {
        if (sql.includes("hour_coverage")) return { rows: [["Standard", hour, hour]] };
        if (sql.includes("unique_hourly")) {
            return {
                rows: ["8 passives", "12 passives"].map((passives) => [
                    "Large Cluster Jewel",
                    1,
                    0,
                    "base",
                    `Minions deal 10% increased Damage · ${passives} · ilvl 84+`,
                    hour,
                    1,
                    { divine: { min: 2, median: 2 } },
                ]),
            };
        }
        return { rows: [] };
    }) as unknown as TDatabase;

    await Promise.all([loadArbitrageMarket(db, "1", null), loadClusterRecipeMarket(db, null, 84)]);

    expect(spans).toContainEqual(
        expect.objectContaining({
            name: "arbitrage.vendor_recipes",
            attributes: { "arbitrage.game": "1" },
        }),
    );
    expect(spans).toContainEqual(
        expect.objectContaining({
            name: "market.exchange_prices",
            parent: "arbitrage.vendor_recipes",
        }),
    );
    expect(spans).toContainEqual(
        expect.objectContaining({
            name: "crafting.recipe_hourly_listings",
            parent: "arbitrage.cluster_recipes",
            attributes: { "db.rows": 2, "recipe.markets": expect.any(Number) },
        }),
    );
    // Both price selections reuse the same hour's conversion.
    expect(spans.filter(({ name }) => name === "crafting.recipe_exchange_rates")).toEqual([
        expect.objectContaining({ parent: "crafting.recipe_select_quotes" }),
    ]);
    expect(spans).toContainEqual(
        expect.objectContaining({
            name: "crafting.recipe_select_quotes",
            parent: "arbitrage.cluster_recipes",
            attributes: { "recipe.quotes": 0, "recipe.rate_hours": 1 },
        }),
    );
});

it.each(["", "clusters", "forbidden"])(
    "loads only the selected jewel market for tab '%s' and shares league and price queries",
    async (tab) => {
        const { dbContext } = await import("~/context");
        const { loader } = await import("~/routes/arbitrage/poe1");
        const context = new RouterContextProvider();
        const query = vi.fn(async (sql: string) => {
            if (sql.includes("hour_coverage"))
                return { rows: [["Standard", 1792836000, 1792836000, 1, 0]] };
            return { rows: [] };
        });
        context.set(dbContext, drizzle(query) as unknown as TDatabase);
        const url = new URL("https://example.invalid/1/arbitrage");
        if (tab) url.searchParams.set("tab", tab);
        const data = await loader({
            context,
            request: new Request(url),
            url,
            params: {},
            pattern: "/1/arbitrage",
        });
        expect(Boolean(data.clusterRecipe)).toBe(tab === "clusters");
        expect(Boolean(data.forbiddenIdentify)).toBe(tab === "forbidden");
        const reads = (table: string) =>
            query.mock.calls.filter(([sql]) => sql.includes(table)).length;
        expect(reads("hour_coverage")).toBe(1);
        expect(reads("currency_market")).toBe(1);
        expect(reads("unique_hourly")).toBe(tab ? 1 : 0);
    },
);
