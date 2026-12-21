import {
    CallToolResultSchema,
    InitializeResultSchema,
    ListToolsResultSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { itemQuerySchema, normalizeApiItem } from "@poe-tools/item-query";
import { exchangeCurrencyId, quoteExchangeSnapshot } from "@poe-tools/market";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { api } from "~/api/router.server";
import { MAP_CRAFTING_OPTIONS } from "~/data/map-crafting-options";
import { MAP_DEVICE_UNLOCKS } from "~/data/map-device-unlocks";
import { SCARABS } from "~/data/scarab-data";
import { createDbConnection } from "~/db/client";
import * as bossQueries from "~/db/queries/boss-rota.queries";
import * as collectorQueries from "~/db/queries/collector-items.queries";
import * as craftingExchangeQueries from "~/db/queries/crafting-exchange.queries";
import * as exchangeMembership from "~/db/queries/crafting-exchange-membership.queries";
import * as craftingMarketQueries from "~/db/queries/crafting-market.queries";
import * as craftingRecipeQueries from "~/db/queries/crafting-recipes.queries";
import * as exchangeQueries from "~/db/queries/exchange-snapshots.queries";
import * as marketQueries from "~/db/queries/market.queries";
import * as rateQueries from "~/db/queries/market-rates.queries";
import { calculateRecipeScenario } from "~/lib/arbitrage";
import { calculateClusterRecipe } from "~/lib/cluster-recipe";
import { CraftingEngine, seededRandom } from "~/lib/crafting-engine";
import { bindExchangePrice, markExchangePriceUnavailable } from "~/lib/crafting-exchange";
import { calculateCraftingGraph } from "~/lib/crafting-graph-simulation";
import { createCraftingItemQuery } from "~/lib/crafting-item-query";
import { exportCraftingItemText } from "~/lib/crafting-item-text";
import { bindCohortPurchasePrice, livePurchasePrices } from "~/lib/crafting-market";
import { craftingNodeCostKey } from "~/lib/crafting-node-prices";
import { FossilOptimizer, fossilOptimizationSchema } from "~/lib/crafting-optimizer";
import { craftingPresets, listCraftingPresets, projectFromPreset } from "~/lib/crafting-presets";
import { rulesetReference } from "~/lib/crafting-rulesets";
import { CraftingProcess } from "~/lib/crafting-simulation";
import { bindCraftingSourcePrice, markVendorPriceUnavailable } from "~/lib/crafting-sources";
import {
    CraftingWorkbenchCalculation,
    editCraftingStartingItem,
    emulateCraftingItem,
} from "~/lib/crafting-workbench";
import { parseCraftingWorkspace } from "~/lib/crafting-workspace";
import { calculateForbiddenIdentify } from "~/lib/forbidden-identify";
import { calculateRecombinatorPlan } from "~/lib/recombinator";
import { exampleRecombinatorDraft, parseRecombinatorDraft } from "~/lib/recombinator-plan";
import { listTamedBeasts } from "~/lib/tamed-beasts";
import { handleMcpRequest } from "~/mcp/server.server";
import * as rankings from "~/operations/exchange-ranking.server";
import { importPlannerShare } from "~/operations/import-share";
import type { OperationContext } from "~/operations/operation";
import { editPlanner, newPlannerSet } from "~/operations/planner";
import { operations } from "~/operations/registry.server";
import {
    ClusterRecipeSnapshotSchema,
    DEFAULT_ARBITRAGE_OPTIONS,
    ForbiddenIdentifySnapshotSchema,
} from "~/schemas/arbitrage";
import { craftingCatalogSchema, craftingMethodSchema } from "~/schemas/crafting";
import { craftingGraphSchema } from "~/schemas/crafting-graph";
import { craftingItemQueryTextResultSchema } from "~/schemas/crafting-item-query-text";
import { craftingSourceQuoteSchema } from "~/schemas/crafting-sources";
import type { CraftingItemEdit } from "~/schemas/crafting-workbench";
import { rankingInput } from "~/schemas/exchange-ranking";
import { STORAGE_VERSION, type StorageData } from "~/schemas/storage";
import * as craftingSources from "~/services/crafting-sources.server";
import { ServerTiming } from "~/services/server-timing.server";
import { engine329, ruleset329 } from "./crafting-329-fixtures";
import {
    commodityQuote,
    convertedCommodityQuote,
    emptyResonatorQuote,
    legacyResonatorPrice,
    unravellingId,
    unravellingName,
    unravellingQuote,
} from "./crafting-commodity-fixtures";
import { conditionalTransmuteGraph } from "./crafting-conditional-fixtures";
import {
    exchangeGraph,
    exchangeQuote,
    exchangeSnapshot,
    transmuteId,
} from "./crafting-exchange-fixtures";
import { catalog as craftingCatalog, engine as fixtureEngine } from "./crafting-fixtures";
import { firstItem, graphFixture, quote } from "./crafting-graph-fixtures";
import {
    historyIndex,
    retainedEngine,
    retainedRevision,
    retainedTransmuteGraph,
} from "./crafting-history-fixtures";
import {
    adaptiveMarketCandidate,
    donorFamilyMarketFixture,
    marketCandidate,
    marketGraph,
} from "./crafting-market-fixtures";
import { recipeSourceHour, yellowBeastComponent } from "./crafting-source-fixtures";
import { scouringMarketFixture, sourceMarketFixture } from "./crafting-source-market-fixtures";
import {
    vendorCurrencyInputId,
    vendorCurrencyOutputId,
    vendorCurrencyQuote,
    vendorHour,
    vendorInputId,
    vendorOutputId,
    vendorQuote,
} from "./crafting-vendor-upgrade-fixtures";
import {
    fossilOptimizationFixture,
    workbenchCatalog,
    workbenchProject,
} from "./crafting-workbench-fixtures";
import { catalogFixture } from "./fixtures/recombinator-catalog";
import { marketExchangeFixture, marketFixture } from "./market-fixtures";

vi.mock("~/services/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const context: OperationContext = {
    db: createDbConnection("mysql://test:test@localhost/poe_test"),
    loadCatalog: async () => catalogFixture,
    loadWorkbenchCatalog: async (game) => workbenchCatalog(game),
    loadCraftingRulesets: async () => historyIndex,
    loadCraftingRevision: retainedRevision,
    origin: "https://poe.boats",
    caller: null,
};
const runtime = async () => context;
// Graphs for a retained revision are built from the catalog that revision published.
const publishedEngine = retainedEngine;
const workspaceFixture = () =>
    parseCraftingWorkspace({
        format: 1,
        projects: [{ graph: graphFixture(), revision: 2, updatedAt: "2026-10-07T00:00:00.000Z" }],
        builds: [
            {
                id: "build",
                name: "Axe build",
                game: "poe1",
                revision: 1,
                updatedAt: "2026-10-07T00:00:00.000Z",
                members: [{ id: "axe", kind: "reference", projectId: graphFixture().id }],
            },
        ],
        tabs: [graphFixture().id],
        activeProjectId: graphFixture().id,
    });
const RpcSchema = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });
const RouteSchema = z.object({
    operationId: z.string(),
    responses: z.record(
        z.string(),
        z.object({ content: z.record(z.string(), z.object({ schema: z.unknown() })) }),
    ),
    requestBody: z
        .object({ content: z.record(z.string(), z.object({ schema: z.unknown() })) })
        .optional(),
});
const DocumentSchema = z.object({ paths: z.record(z.string(), z.record(z.string(), RouteSchema)) });

async function mcp(method: string, params?: unknown, authenticated = false) {
    return handleMcpRequest(
        new Request("https://poe.boats/mcp", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                accept: "application/json, text/event-stream",
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
        async () =>
            authenticated
                ? {
                      ...context,
                      caller: {
                          id: "owner",
                          name: "Test",
                          email: "test@example.com",
                          role: "user",
                      },
                  }
                : context,
    );
}

const cohortPolicies = [
    undefined,
    "adaptive-v1",
    "display-equivalent-v1",
    "exchange-v1",
    "chrome",
    "canonical-base",
    "fractured-fossil-v1",
    "scour-v1",
] as const;

function cohortPricingFixture(policy: (typeof cohortPolicies)[number]) {
    if (policy === "scour-v1") {
        const ruleset = historyIndex.revisions.find(
            (entry) => entry.game === "poe1" && entry.revision === "r14",
        )!;
        return {
            ...scouringMarketFixture(true, true, rulesetReference(ruleset)),
            window: undefined,
        };
    }
    if (policy === "fractured-fossil-v1") {
        const ruleset = historyIndex.revisions.find(
            (entry) => entry.game === "poe1" && entry.revision === "r11",
        )!;
        return { ...sourceMarketFixture(true, true, rulesetReference(ruleset)), window: undefined };
    }
    const window = policy === "adaptive-v1" ? policy : undefined;
    const family =
        policy === "display-equivalent-v1"
            ? donorFamilyMarketFixture(engine329, ruleset329)
            : undefined;
    const candidate = structuredClone(
        family?.candidate ?? (window ? adaptiveMarketCandidate() : marketCandidate),
    );
    if (family) candidate.assumption = "display-equivalent-v1";
    if (policy === "exchange-v1" || policy === "chrome") {
        const currency = policy === "chrome" ? "chrome" : "divine";
        const itemId = exchangeCurrencyId(currency)!;
        const chaos = exchangeCurrencyId("chaos")!;
        candidate.latest.prices = { [currency]: candidate.latest.prices.chaos! };
        candidate.conversion = "exchange-v1";
        candidate.exchange = {
            currency,
            quote: quoteExchangeSnapshot(
                {
                    ...exchangeSnapshot,
                    hour: candidate.latest.hour,
                    marketId: `${itemId}|${chaos}`,
                    volumeTraded: { [itemId]: 10, [chaos]: 1000 },
                },
                itemId,
                chaos,
            )!,
        };
    }
    const graph = family?.graph ?? marketGraph();
    if (policy === "canonical-base") {
        const node = graph.nodes[0]!;
        if (node.kind !== "acquire" || node.alternatives[0]?.kind !== "purchase")
            throw new Error("Fixture");
        const item = fixtureEngine.createItem("Metadata/Items/Armours/Boots/BootsAtlas1", 86);
        node.alternatives[0].item = item;
        candidate.definition.query.groups[0]!.filters[0] = {
            kind: "base",
            field: "baseType",
            values: ["Two-Toned Boots"],
        };
        candidate.definition.query.groups[0]!.filters.push({
            kind: "base",
            field: "baseId",
            values: [item.baseId],
        });
    }
    return { graph, candidate, window };
}

describe("transport parity", () => {
    beforeEach(() => vi.restoreAllMocks());

    it("refuses a vendor price after a failed refresh through HTTP and MCP", async () => {
        const bound = bindCraftingSourcePrice(
            exchangeGraph(),
            fixtureEngine,
            vendorOutputId,
            vendorQuote,
        );
        const lookup = vi.spyOn(craftingSources, "findCraftingSourcePrices").mockResolvedValue({
            quotes: {},
            missing: { [vendorOutputId]: "No current ingredient quote." },
        });
        const unavailable = markVendorPriceUnavailable(bound, vendorOutputId);
        const input = { graph: bound };
        const expected = {
            graph: unavailable,
            issues: [`${vendorOutputId}: No current ingredient quote.`],
        };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/market/refresh",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "refresh_crafting_item_prices", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
        const calculation = { graph: unavailable, options: { estimateIterations: 1 } };
        const calculated = await api.request(
            "https://poe.boats/api/v1/crafting/graph/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(calculation),
            },
            { runtime },
        );
        expect(calculated.status).toBe(400);
        expect(await calculated.json()).toMatchObject({
            error: expect.stringContaining("vendor ingredient exchange price is unavailable"),
        });
        const calculateRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "calculate_crafting_graph",
                    arguments: calculation,
                })
            ).json(),
        );
        const calculateResult = CallToolResultSchema.parse(calculateRpc.result);
        expect(calculateResult.isError).toBe(true);
        expect(JSON.stringify(calculateResult.content)).toContain(
            "vendor ingredient exchange price is unavailable",
        );
        lookup.mockRestore();
    });

    it.each(["poe1", "poe2"] as const)(
        "lists %s common crafts identically over HTTP and MCP",
        async (game) => {
            const input = { game };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/presets",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            const expected = { presets: listCraftingPresets(game) };
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(expected);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "list_crafting_presets", arguments: input })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
        },
    );

    it.each(craftingPresets)("creates $name identically over HTTP and MCP", async (preset) => {
        const ruleset = historyIndex.revisions.find(
            (entry) => entry.game === "poe1" && entry.revision === "r11",
        )!;
        const input = { game: "poe1", ruleset: rulesetReference(ruleset), presetId: preset.id };
        const expected = projectFromPreset(await publishedEngine(ruleset), ruleset, preset.id);
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/graph/from-preset",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ graph: { ...expected, id: expect.any(String) } });
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "create_crafting_graph_from_preset",
                    arguments: input,
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual({
            graph: { ...expected, id: expect.any(String) },
        });
    });

    it.each([
        ["r8", "physical-bow", 0],
        ["r9", "physical-bow", 3],
        ["r8", "tailwind-boots", 0],
        ["r9", "tailwind-boots", 2],
        ["r8", "life-block-shield", 0],
        ["r9", "life-block-shield", 6],
    ] as const)(
        "preserves %s %s preparation support over HTTP and MCP",
        async (revision, presetId, count) => {
            const ruleset = historyIndex.revisions.find(
                (entry) => entry.game === "poe1" && entry.revision === revision,
            )!;
            const input = {
                game: "poe1",
                ruleset: rulesetReference(ruleset),
                presetId,
            };
            const expected = projectFromPreset(
                await publishedEngine(ruleset),
                ruleset,
                input.presetId,
            );
            const production = expected.nodes.flatMap((node) =>
                node.kind === "acquire"
                    ? node.alternatives.filter((alternative) => alternative.kind === "production")
                    : [],
            );
            expect(production).toHaveLength(count);
            for (const node of expected.nodes)
                if (node.kind === "acquire")
                    expect(node.choice).toEqual({ mode: "pinned", alternativeId: "buy" });
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/graph/from-preset",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({
                graph: { ...expected, id: expect.any(String) },
            });
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "create_crafting_graph_from_preset",
                        arguments: input,
                    })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual({
                graph: { ...expected, id: expect.any(String) },
            });
        },
    );

    it.each([
        ["r14", "life-block-shield", "recovery-make-base"],
        ["r15", "life-block-shield", "recovery-make-base"],
    ] as const)(
        "preserves %s %s direct Shaper preparation over HTTP and MCP",
        async (revision, presetId, nodeId) => {
            const ruleset = historyIndex.revisions.find(
                (entry) => entry.game === "poe1" && entry.revision === revision,
            )!;
            const input = { game: "poe1", ruleset: rulesetReference(ruleset), presetId };
            const expected = projectFromPreset(fixtureEngine, ruleset, presetId);
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/graph/from-preset",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(200);
            const http = z.object({ graph: craftingGraphSchema }).parse(await response.json());
            expect(http.graph).toEqual({ ...expected, id: expect.any(String) });
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "create_crafting_graph_from_preset",
                        arguments: input,
                    })
                ).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            expect(result.isError).not.toBe(true);
            const tool = z.object({ graph: craftingGraphSchema }).parse(result.structuredContent);
            expect({ ...tool.graph, id: http.graph.id }).toEqual(http.graph);
            for (const graph of [http.graph, tool.graph]) {
                const node = graph.nodes.find((entry) => entry.id === nodeId);
                if (node?.kind !== "acquire") throw new Error("Expected base acquisition.");
                expect(node.choice).toEqual({ mode: "pinned", alternativeId: "buy" });
                const production = node.alternatives.find((entry) => entry.id === "make-shaper");
                const source = graph.nodes.find((entry) => entry.id === `${nodeId}-influence-base`);
                if (revision === "r14") {
                    expect(production).toBeUndefined();
                    expect(source).toBeUndefined();
                } else {
                    expect(production).toMatchObject({ kind: "production", id: "make-shaper" });
                    expect(source).toMatchObject({
                        kind: "acquire",
                        alternatives: expect.arrayContaining([
                            expect.objectContaining({
                                kind: "purchase",
                                id: "buy",
                                item: expect.objectContaining({ rarity: "normal", influences: [] }),
                                sourcePreparation: { kind: "influence-ready-v1" },
                            }),
                        ]),
                    });
                }
            }
        },
    );

    it("preserves r16 extended shield base sources over HTTP and MCP", async () => {
        const presetId = "life-block-shield";
        const ruleset = historyIndex.revisions.find(
            (entry) => entry.game === "poe1" && entry.revision === "r22",
        )!;
        const input = { game: "poe1", ruleset: rulesetReference(ruleset), presetId };
        const expected = projectFromPreset(fixtureEngine, ruleset, presetId);
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/graph/from-preset",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(200);
        const http = z.object({ graph: craftingGraphSchema }).parse(await response.json());
        expect(http.graph).toEqual({ ...expected, id: expect.any(String) });
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "create_crafting_graph_from_preset",
                    arguments: input,
                })
            ).json(),
        );
        const result = CallToolResultSchema.parse(rpc.result);
        expect(result.isError).not.toBe(true);
        const tool = z.object({ graph: craftingGraphSchema }).parse(result.structuredContent);
        expect({ ...tool.graph, id: http.graph.id }).toEqual(http.graph);
        for (const graph of [http.graph, tool.graph]) {
            for (const node of graph.nodes)
                if (node.kind === "acquire")
                    expect(node.choice).toEqual({ mode: "pinned", alternativeId: "buy" });
            const sourceId = "shield-make-heat-influence-base";
            const source = graph.nodes.find((node) => node.id === sourceId);
            if (source?.kind !== "acquire") throw new Error("Missing r16 source acquisition.");
            expect(source.alternatives.map((entry) => entry.id)).toEqual([
                "buy",
                "buy-scour",
                "buy-scour-crafted",
                "buy-scour-enchanted",
                "buy-scour-crafted-enchanted",
            ]);
            for (const alternative of source.alternatives) {
                if (alternative.kind !== "purchase") throw new Error("Expected source purchase.");
                expect(alternative.item).toMatchObject({
                    rarity: "normal",
                    influences: [],
                    mods: [],
                });
                if (alternative.id === "buy") {
                    expect(alternative.sourcePreparation).toEqual({ kind: "influence-ready-v1" });
                } else {
                    expect(alternative.sourcePreparation).toEqual({
                        kind: "scour-v1",
                        crafted: alternative.id.includes("crafted"),
                        enchanted: alternative.id.includes("enchanted"),
                    });
                }
            }
            for (const nodeId of ["block-make-base", "max-res-make-base"]) {
                const target = graph.nodes.find((node) => node.id === nodeId);
                if (target?.kind !== "acquire") throw new Error("Missing Heat checkpoint.");
                expect(target.alternatives).toContainEqual(
                    expect.objectContaining({
                        kind: "production",
                        id: "make-shaper",
                        nodeId: "shield-make-heat-influence-scour",
                    }),
                );
            }
        }
    });

    it.each(["poe1", "poe2"] as const)(
        "publishes the same current %s workbench catalog on both transports",
        async (game) => {
            const response = await api.request(
                `https://poe.boats/api/v1/crafting/workbench/catalog?game=${game}`,
                {},
                { runtime },
            );
            expect(response.status).toBe(200);
            const http = z.object({ catalog: craftingCatalogSchema }).parse(await response.json());
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "get_crafting_workbench_catalog",
                        arguments: { game },
                    })
                ).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            expect(result.isError).not.toBe(true);
            expect(result.structuredContent).toEqual(http);
            expect(http.catalog.game).toBe(game);
            expect(http.catalog.patch).toBe(workbenchCatalog(game).patch);
            expect(Object.keys(http.catalog.bases)).toEqual(
                Object.keys(workbenchCatalog(game).bases),
            );
        },
    );

    it.each(["poe1", "poe2"] as const)(
        "shares %s workbench calculation and emulation through HTTP and MCP",
        async (game) => {
            const project = workbenchProject(game);
            const catalog = workbenchCatalog(game);
            const cases: [string, string, unknown, unknown][] = [];
            for (const mode of ["calculate", "sample", "process"] as const) {
                const calculation = new CraftingWorkbenchCalculation(catalog, project, mode);
                while (!calculation.runBatch()) {
                    /* complete bounded fixture */
                }
                cases.push([
                    "calculate_crafting_workbench",
                    "calculate",
                    { project, mode },
                    { result: calculation.result() },
                ]);
            }
            const process = new CraftingProcess(
                new CraftingEngine(catalog),
                project,
                seededRandom(project.seed),
            );
            while (!process.done) process.advance();
            cases.push([
                "emulate_crafting_process",
                "process",
                { project },
                { result: process.result() },
            ]);
            const command = { kind: "apply", method: project.method } as const;
            cases.push([
                "emulate_crafting_item",
                "emulate",
                {
                    game,
                    patch: project.patch,
                    item: project.item,
                    command,
                    seed: project.seed,
                },
                {
                    result: emulateCraftingItem(
                        new CraftingEngine(catalog),
                        project.item,
                        command,
                        project.seed,
                    ),
                },
            ]);
            for (const [name, path, input, expected] of cases) {
                const response = await api.request(
                    `https://poe.boats/api/v1/crafting/workbench/${path}`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(input),
                    },
                    { runtime },
                );
                expect(response.status, await response.clone().text()).toBe(200);
                expect(await response.json()).toEqual(JSON.parse(JSON.stringify(expected)));
                const rpc = RpcSchema.parse(
                    await (await mcp("tools/call", { name, arguments: input })).json(),
                );
                const result = CallToolResultSchema.parse(rpc.result);
                expect(result.isError).not.toBe(true);
                expect(result.structuredContent).toEqual(JSON.parse(JSON.stringify(expected)));
            }
        },
    );

    it.each([false, true])(
        "shares seeded fossil rankings and unknown prices on HTTP and MCP (Allflame: %s)",
        async (allflame) => {
            const input = fossilOptimizationFixture(allflame);
            delete input.project.prices[input.options.fossils[0]!];
            const before = structuredClone(input);
            for (const partition of [undefined, { index: 1, count: 2 }]) {
                const options = { ...input.options, partition };
                const optimizer = new FossilOptimizer(
                    fixtureEngine,
                    input.project.item,
                    input.project.target,
                    input.project.prices,
                    input.project.seed,
                    options,
                );
                while (!optimizer.runBatch()) {
                    /* Complete bounded fixture. */
                }
                const expected = { result: fossilOptimizationSchema.parse(optimizer.result()) };
                const request = { project: input.project, options };
                const response = await api.request(
                    "https://poe.boats/api/v1/crafting/workbench/optimize-fossils",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(request),
                    },
                    { runtime },
                );
                expect(response.status, await response.clone().text()).toBe(200);
                expect(await response.json()).toEqual(JSON.parse(JSON.stringify(expected)));
                const rpc = RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "optimize_crafting_fossils",
                            arguments: request,
                        })
                    ).json(),
                );
                const result = CallToolResultSchema.parse(rpc.result);
                expect(result.isError).not.toBe(true);
                expect(result.structuredContent).toEqual(JSON.parse(JSON.stringify(expected)));
                expect(expected.result.byAttempts.some((entry) => entry.cost === null)).toBe(true);
            }
            expect(input).toEqual(before);
        },
    );

    it("refuses stale, ineligible and oversized fossil searches on both transports", async () => {
        const input = fossilOptimizationFixture();
        const options = input.options;
        for (const request of [
            { ...input, project: { ...input.project, patch: "old" } },
            { ...input, project: { ...input.project, target: { groups: [] } } },
            { ...input, project: workbenchProject("poe2") },
            { ...input, options: { ...options, fossils: ["missing"] } },
            {
                ...input,
                options: { ...options, fossils: [options.fossils[0], options.fossils[0]] },
            },
            { ...input, options: { ...options, partition: { index: 2, count: 2 } } },
            { ...input, options: { ...options, trials: 5001 } },
            {
                ...input,
                options: {
                    ...options,
                    fossils: fixtureEngine
                        .availableFossils(input.project.item)
                        .slice(0, 8)
                        .map((entry) => entry.id),
                    maxSockets: 4,
                    trials: 1000,
                },
            },
        ]) {
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/workbench/optimize-fossils",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(request),
                },
                { runtime },
            );
            expect(response.status).toBe(400);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "optimize_crafting_fossils",
                        arguments: request,
                    })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
        }
    });

    it.each(["poe1", "poe2"] as const)(
        "shares %s starting-item editing and text export without mutating supplied state",
        async (game) => {
            const project = workbenchProject(game);
            const engine = new CraftingEngine(workbenchCatalog(game));
            const item = { ...project.item, rarity: "rare" as const };
            const id = engine.pool(item)[0]!.id;
            const added = engine.addStartingMod(item, id, seededRandom(17));
            const commands: CraftingItemEdit[] = [
                { kind: "create", baseId: item.baseId, level: item.level },
                { kind: "add-mod", item, id, source: "natural", seed: 17 },
                { kind: "flag", item: added, flag: "corrupted", enabled: true },
                {
                    kind: "flag",
                    item: { ...added, corrupted: true },
                    flag: "mirrored",
                    enabled: true,
                },
                { kind: "validate", item: { ...added, level: 100 } },
            ];
            if (game === "poe2") {
                const baseId = Object.entries(engine.catalog.bases).find(
                    ([, base]) => base.name === "Rusted Cuirass",
                )![0];
                commands.push({
                    kind: "passive",
                    item: engine.createItem(baseId),
                    id: "elemental32",
                });
            }
            const before = structuredClone(commands);
            for (const command of commands) {
                const input = { game, patch: project.patch, command };
                const expected = { item: editCraftingStartingItem(engine, command) };
                const response = await api.request(
                    "https://poe.boats/api/v1/crafting/workbench/item",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(input),
                    },
                    { runtime },
                );
                expect(response.status, await response.clone().text()).toBe(200);
                expect(await response.json()).toEqual(JSON.parse(JSON.stringify(expected)));
                const rpc = RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "edit_crafting_starting_item",
                            arguments: input,
                        })
                    ).json(),
                );
                const result = CallToolResultSchema.parse(rpc.result);
                expect(result.isError).not.toBe(true);
                expect(result.structuredContent).toEqual(JSON.parse(JSON.stringify(expected)));
            }
            const input = { game, patch: project.patch, item: added };
            const expected = { text: exportCraftingItemText(engine, added) };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/workbench/item-text",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status, await response.clone().text()).toBe(200);
            expect(await response.json()).toEqual(expected);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "export_crafting_item_text", arguments: input })
                ).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            expect(result.isError).not.toBe(true);
            expect(result.structuredContent).toEqual(expected);
            expect(commands).toEqual(before);
        },
    );

    it.each(["poe1", "poe2"] as const)(
        "refuses stale and invalid %s starting-item edits and text exports",
        async (game) => {
            const project = workbenchProject(game);
            const input = { game, patch: project.patch };
            const engine = new CraftingEngine(workbenchCatalog(game));
            const item = { ...project.item, rarity: "rare" as const };
            const id = engine.pool(item)[0]!.id;
            const roll = engine.rollMod(id, seededRandom(1));
            const forged = {
                ...item,
                mods: [{ ...roll, values: roll.values.map(() => 99999999) }],
            };
            const cases: [string, string, unknown][] = [
                [
                    "edit_crafting_starting_item",
                    "item",
                    {
                        ...input,
                        patch: "old",
                        command: { kind: "create", baseId: item.baseId, level: 86 },
                    },
                ],
                [
                    "edit_crafting_starting_item",
                    "item",
                    {
                        ...input,
                        command: {
                            kind: "flag",
                            item,
                            flag: game === "poe1" ? "sanctified" : "split",
                            enabled: true,
                        },
                    },
                ],
                [
                    "edit_crafting_starting_item",
                    "item",
                    { ...input, command: { kind: "validate", item: forged } },
                ],
                [
                    "edit_crafting_starting_item",
                    "item",
                    {
                        ...input,
                        command: {
                            kind: "add-mod",
                            item,
                            id: "missing",
                            source: "natural",
                            seed: 1,
                        },
                    },
                ],
                [
                    "edit_crafting_starting_item",
                    "item",
                    { ...input, command: { kind: "passive", item, id: "missing" } },
                ],
                ["export_crafting_item_text", "item-text", { ...input, patch: "old", item }],
                ["export_crafting_item_text", "item-text", { ...input, item: forged }],
            ];
            for (const [name, path, request] of cases) {
                const response = await api.request(
                    `https://poe.boats/api/v1/crafting/workbench/${path}`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(request),
                    },
                    { runtime },
                );
                expect(response.status).toBe(400);
                const rpc = RpcSchema.parse(
                    await (await mcp("tools/call", { name, arguments: request })).json(),
                );
                expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
            }
        },
    );

    it("refuses stale workbench builds, unbounded work and illegal item choices on both transports", async () => {
        const project = workbenchProject("poe1");
        const cases: [string, string, unknown][] = [
            [
                "calculate_crafting_workbench",
                "calculate",
                { project: { ...project, patch: "old" } },
            ],
            [
                "calculate_crafting_workbench",
                "calculate",
                { project: { ...project, target: { groups: [] } } },
            ],
            [
                "calculate_crafting_workbench",
                "calculate",
                { project: { ...project, iterations: 5001 } },
            ],
            [
                "calculate_crafting_workbench",
                "calculate",
                { project: { ...project, iterations: 100, maxActions: 10000 }, mode: "process" },
            ],
            [
                "calculate_crafting_workbench",
                "calculate",
                { project: { ...project, simulationLimit: { kind: "manual" } }, mode: "sample" },
            ],
            ["emulate_crafting_process", "process", { project: { ...project, steps: [] } }],
            [
                "emulate_crafting_item",
                "emulate",
                {
                    game: project.game,
                    patch: "old",
                    item: project.item,
                    command: { kind: "apply", method: project.method },
                    seed: 1,
                },
            ],
            [
                "emulate_crafting_item",
                "emulate",
                {
                    game: project.game,
                    patch: project.patch,
                    item: project.item,
                    command: { kind: "choose-allflame", index: 0 },
                    seed: 1,
                },
            ],
        ];
        for (const [name, path, input] of cases) {
            const response = await api.request(
                `https://poe.boats/api/v1/crafting/workbench/${path}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(400);
            const rpc = RpcSchema.parse(
                await (await mcp("tools/call", { name, arguments: input })).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
        }
    });

    it.each(["lookup", "binding", "refresh", "wrong league", "incomplete recipe"] as const)(
        "shares supplemental %s through HTTP and MCP",
        async (scenario) => {
            const graph = exchangeGraph();
            const id = "EinharMasterCraftMorrigan7";
            const sourceQuote = craftingSourceQuoteSchema.parse({
                source: "stash-recipe",
                game: "poe1",
                realm: "pc",
                league: graph.league,
                currency: "chaos",
                id,
                yellowBeasts: "listing-count-weighted-mean-v1",
                hour: recipeSourceHour,
                amount: 607,
                components: [
                    { itemKey: "Craicic Sand Spitter", unitPrice: 1 },
                    { itemKey: "Black Morrigan", unitPrice: 600 },
                ]
                    .map((component) => ({
                        ...component,
                        quantity: 1,
                        listingCount: 100,
                        hour: recipeSourceHour,
                    }))
                    .concat([yellowBeastComponent]),
            });
            if (sourceQuote.source !== "stash-recipe") throw new Error("Expected beast source");
            const prices = { quotes: { [id]: sourceQuote }, missing: {} };
            const lookup = vi
                .spyOn(craftingSources, "findCraftingSourcePrices")
                .mockResolvedValue(prices);
            const bound = bindCraftingSourcePrice(graph, fixtureEngine, id, sourceQuote);
            const cases = {
                lookup: [
                    "find_crafting_source_prices",
                    "/market/sources",
                    { graph, ids: [id], realm: "pc" },
                    prices,
                ],
                binding: [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    { graph, id, quote: sourceQuote },
                    { graph: bound },
                ],
                refresh: [
                    "refresh_crafting_item_prices",
                    "/market/refresh",
                    { graph: bound },
                    { graph: bound, issues: [] },
                ],
                "wrong league": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    { graph, id, quote: { ...sourceQuote, league: "Other" } },
                    null,
                ],
                "incomplete recipe": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    {
                        graph,
                        id,
                        quote: { ...sourceQuote, components: sourceQuote.components.slice(0, 2) },
                    },
                    null,
                ],
            } as const;
            const [name, path, input, expected] = cases[scenario];
            const response = await api.request(
                `https://poe.boats/api/v1/crafting${path}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(expected === null ? 400 : 200);
            const rpc = RpcSchema.parse(
                await (await mcp("tools/call", { name, arguments: input })).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            if (expected === null) expect(result.isError).toBe(true);
            else {
                expect(await response.json()).toEqual(expected);
                expect(result.structuredContent).toEqual(expected);
            }
            lookup.mockRestore();
        },
    );

    it.each(["market", "manual", "wrong identity"] as const)(
        "checks legacy resonator %s provenance before HTTP/MCP calculation",
        async (scenario) => {
            const id = emptyResonatorQuote.id;
            const price =
                scenario === "wrong identity"
                    ? bindCraftingSourcePrice(
                          exchangeGraph(),
                          fixtureEngine,
                          commodityQuote.id,
                          commodityQuote,
                      ).prices[commodityQuote.id]!
                    : { ...legacyResonatorPrice(), source: scenario };
            const graph = {
                ...exchangeGraph(),
                iterations: 1,
                prices: { [id]: price },
            };
            const input = { graph, options: { estimateIterations: 1, workLimit: 100 } };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/graph/calculate",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(scenario === "manual" ? 200 : 400);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "calculate_crafting_graph", arguments: input })
                ).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            if (scenario !== "manual") {
                expect(await response.text()).toContain("no verified empty provenance");
                expect(result.isError).toBe(true);
                expect(result.structuredContent).toBeUndefined();
            } else {
                expect(result.isError).not.toBe(true);
                expect(result.structuredContent).toEqual(await response.json());
            }
            expect(graph.prices[id]?.amount).toBe(16.5);
        },
    );

    describe.each([
        { commodity: commodityQuote, converted: convertedCommodityQuote },
        ...[
            "Metadata/Items/Delve/DelveSocketableCurrencyReroll4",
            "Metadata/Items/Delve/DelveStackableSocketableCurrencyReroll4",
        ].map((id) => ({
            commodity: { ...emptyResonatorQuote, id },
            converted: {
                ...convertedCommodityQuote,
                id,
                baseType: emptyResonatorQuote.baseType,
                variant: emptyResonatorQuote.variant,
            },
        })),
        {
            commodity: unravellingQuote,
            converted: { ...convertedCommodityQuote, id: unravellingId, baseType: unravellingName },
        },
        {
            commodity: {
                ...commodityQuote,
                id: "Metadata/Items/Currency/CurrencyDelveCraftingSockets",
                baseType: "Fundamental Fossil",
            },
            converted: {
                ...convertedCommodityQuote,
                id: "Metadata/Items/Currency/CurrencyDelveCraftingSockets",
                baseType: "Fundamental Fossil",
            },
        },
    ])(
        "captured $commodity.baseType",
        ({ commodity: commodityQuote, converted: convertedCommodityQuote }) => {
            const essenceId = commodityQuote.id;
            it.each([
                "lookup",
                "binding",
                "refresh",
                "wrong identity",
                "invalid counts",
                "invalid provenance",
                "conversion",
                "invalid conversion",
            ] as const)("shares captured commodity %s through HTTP and MCP", async (scenario) => {
                const graph = exchangeGraph();
                const membership = vi
                    .spyOn(exchangeMembership, "knownCraftingExchangeItems")
                    .mockResolvedValue(new Set());
                const prices = { quotes: { [essenceId]: commodityQuote }, missing: {} };
                const lookup = vi
                    .spyOn(craftingSources, "findCraftingSourcePrices")
                    .mockResolvedValue(prices);
                const bound = bindCraftingSourcePrice(
                    graph,
                    fixtureEngine,
                    essenceId,
                    commodityQuote,
                );
                const cases = {
                    lookup: [
                        "find_crafting_source_prices",
                        "/market/sources",
                        { graph, ids: [essenceId], realm: "pc", at: commodityQuote.hour },
                        prices,
                    ],
                    binding: [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        { graph, id: essenceId, quote: commodityQuote },
                        { graph: bound },
                    ],
                    refresh: [
                        "refresh_crafting_item_prices",
                        "/market/refresh",
                        { graph: bound },
                        { graph: bound, issues: [] },
                    ],
                    "wrong identity": [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        {
                            graph,
                            id: essenceId,
                            quote: { ...commodityQuote, baseType: "Other Essence" },
                        },
                        null,
                    ],
                    "invalid counts": [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        { graph, id: essenceId, quote: { ...commodityQuote, samples: 26 } },
                        null,
                    ],
                    "invalid provenance": [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        {
                            graph,
                            id: essenceId,
                            quote: {
                                ...commodityQuote,
                                variant:
                                    "variant" in commodityQuote && commodityQuote.variant
                                        ? undefined
                                        : "empty-resonator-v1",
                            },
                        },
                        null,
                    ],
                    conversion: [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        { graph, id: essenceId, quote: convertedCommodityQuote },
                        {
                            graph: bindCraftingSourcePrice(
                                graph,
                                fixtureEngine,
                                essenceId,
                                convertedCommodityQuote,
                            ),
                        },
                    ],
                    "invalid conversion": [
                        "bind_crafting_source_price",
                        "/market/sources/bind",
                        {
                            graph,
                            id: essenceId,
                            quote: { ...convertedCommodityQuote, conversion: undefined },
                        },
                        null,
                    ],
                } as const;
                const [name, path, input, expected] = cases[scenario];
                const response = await api.request(
                    `https://poe.boats/api/v1/crafting${path}`,
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(input),
                    },
                    { runtime },
                );
                expect(response.status).toBe(expected === null ? 400 : 200);
                const rpc = RpcSchema.parse(
                    await (await mcp("tools/call", { name, arguments: input })).json(),
                );
                const result = CallToolResultSchema.parse(rpc.result);
                if (expected === null) expect(result.isError).toBe(true);
                else {
                    expect(await response.json()).toEqual(expected);
                    expect(result.structuredContent).toEqual(expected);
                }
                lookup.mockRestore();
                membership.mockRestore();
            });
        },
    );

    describe.each([
        {
            route: "essence upgrade",
            inputId: vendorInputId,
            outputId: vendorOutputId,
            sourceQuote: vendorQuote,
        },
        {
            route: "NPC currency purchase",
            inputId: vendorCurrencyInputId,
            outputId: vendorCurrencyOutputId,
            sourceQuote: vendorCurrencyQuote,
        },
    ])("$route", ({ inputId, outputId, sourceQuote }) => {
        it.each([
            "lookup",
            "binding",
            "refresh",
            "forged path",
            "forged amount",
            "forged quote",
            "wrong game",
        ] as const)("shares vendor-upgrade %s through HTTP and MCP", async (scenario) => {
            const graph = exchangeGraph();
            const prices = { quotes: { [outputId]: sourceQuote }, missing: {} };
            const lookup = vi
                .spyOn(craftingSources, "findCraftingSourcePrices")
                .mockResolvedValue(prices);
            const bound = bindCraftingSourcePrice(graph, fixtureEngine, outputId, sourceQuote);
            const cases = {
                lookup: [
                    "find_crafting_source_prices",
                    "/market/sources",
                    {
                        graph,
                        ids: [outputId],
                        realm: "pc",
                        at: vendorHour,
                        vendorUpgrade: { inputId },
                    },
                    prices,
                ],
                binding: [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    { graph, id: outputId, quote: sourceQuote },
                    { graph: bound },
                ],
                refresh: [
                    "refresh_crafting_item_prices",
                    "/market/refresh",
                    { graph: bound },
                    { graph: bound, issues: [] },
                ],
                "forged path": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    {
                        graph,
                        id: outputId,
                        quote: { ...sourceQuote, path: { ...sourceQuote.path, quantity: 3 } },
                    },
                    null,
                ],
                "forged amount": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    { graph, id: outputId, quote: { ...sourceQuote, amount: 1 } },
                    null,
                ],
                "forged quote": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    {
                        graph,
                        id: outputId,
                        quote: {
                            ...sourceQuote,
                            ingredient: { ...sourceQuote.ingredient, amount: 1 },
                        },
                    },
                    null,
                ],
                "wrong game": [
                    "bind_crafting_source_price",
                    "/market/sources/bind",
                    { graph, id: outputId, quote: { ...sourceQuote, game: "poe2" } },
                    null,
                ],
            } as const;
            const [name, path, input, expected] = cases[scenario];
            const response = await api.request(
                `https://poe.boats/api/v1/crafting${path}`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(expected === null ? 400 : 200);
            const rpc = RpcSchema.parse(
                await (await mcp("tools/call", { name, arguments: input })).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            if (expected === null) expect(result.isError).toBe(true);
            else {
                expect(await response.json()).toEqual(expected);
                expect(result.structuredContent).toEqual(expected);
            }
            if (scenario === "lookup" || scenario === "refresh")
                expect(lookup.mock.calls.at(-1)?.[2]).toMatchObject({
                    vendorUpgrade: { inputId },
                });
            lookup.mockRestore();
        });
    });

    it.each([
        { field: "purchase method", change: { method: undefined } },
        { field: "purchase instructions", change: { instructions: "No vendor unlock required" } },
        { field: "recipe source", change: { sourceUrl: "https://example.com/unverified-recipe" } },
    ])("refuses changed NPC $field through HTTP and MCP", async ({ change }) => {
        const input = {
            graph: exchangeGraph(),
            id: vendorCurrencyOutputId,
            quote: {
                ...vendorCurrencyQuote,
                path: {
                    ...vendorCurrencyQuote.path,
                    steps: [{ ...vendorCurrencyQuote.path.steps[0]!, ...change }],
                },
            },
        };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/market/sources/bind",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "bind_crafting_source_price",
                    arguments: input,
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
    });

    it.each([undefined, "adaptive-v1"] as const)(
        "shares both-game exchange lookup, history, binding and refresh through HTTP and MCP (%s)",
        async (window) => {
            const lookup = vi.spyOn(craftingExchangeQueries, "findCraftingExchangePrices");
            const history = vi.spyOn(craftingExchangeQueries, "craftingExchangeHistory");
            for (const game of ["poe1", "poe2"] as const) {
                const realm = game === "poe2" ? "poe2" : "pc";
                const ruleset = historyIndex.revisions.find(
                    (entry) => entry.game === game && entry.revision === "r3",
                )!;
                const retained = await retainedRevision(ruleset);
                const graph =
                    game === "poe1"
                        ? exchangeGraph()
                        : {
                              ...retainedTransmuteGraph(ruleset, retained.catalog),
                              league: "Standard",
                          };
                const quote = {
                    ...exchangeQuote,
                    realm,
                    ...(window
                        ? {
                              window,
                              windowStart: exchangeQuote.hour! - 5 * 3600,
                              estimator: "adaptive-volume-ratio-v1" as const,
                          }
                        : {}),
                } as const;
                const prices = { quotes: { [transmuteId]: quote }, missing: {} };
                const historical = {
                    history: [{ ...exchangeSnapshot, realm } as const],
                    nextBefore: null,
                };
                lookup.mockResolvedValue(prices);
                history.mockResolvedValue(historical);
                const bound = bindExchangePrice(graph, transmuteId, quote);
                const cases = [
                    [
                        "find_crafting_exchange_prices",
                        "/market/exchange",
                        {
                            game,
                            realm,
                            league: "Standard",
                            currency: "chaos",
                            itemIds: [transmuteId],
                            window,
                        },
                        prices,
                    ],
                    [
                        "get_crafting_exchange_price_history",
                        "/market/exchange/history",
                        {
                            realm,
                            league: "Standard",
                            itemId: transmuteId,
                            quoteId: exchangeQuote.quoteId,
                        },
                        historical,
                    ],
                    [
                        "bind_crafting_exchange_price",
                        "/market/exchange/bind",
                        { graph, id: transmuteId, quote },
                        { graph: bound },
                    ],
                    [
                        "refresh_crafting_item_prices",
                        "/market/refresh",
                        { graph: bound },
                        { graph: bound, issues: [] },
                    ],
                ] as const;
                for (const [name, path, input, expected] of cases) {
                    const response = await api.request(
                        `https://poe.boats/api/v1/crafting${path}`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(input),
                        },
                        { runtime },
                    );
                    expect(response.status, name).toBe(200);
                    expect(await response.json()).toEqual(expected);
                    const rpc = RpcSchema.parse(
                        await (await mcp("tools/call", { name, arguments: input })).json(),
                    );
                    expect(CallToolResultSchema.parse(rpc.result).structuredContent, name).toEqual(
                        expected,
                    );
                }
                const message =
                    "No captured exchange observation is available at the selected completed hour.";
                const unavailable = { quotes: {}, missing: { [transmuteId]: message } };
                lookup.mockResolvedValue(unavailable);
                for (const [name, path, input, expected] of [
                    [
                        "find_crafting_exchange_prices",
                        "/market/exchange",
                        { ...cases[0][2], at: exchangeSnapshot.hour + 3600 },
                        unavailable,
                    ],
                    [
                        "refresh_crafting_item_prices",
                        "/market/refresh",
                        { graph: bound },
                        {
                            graph: markExchangePriceUnavailable(bound, transmuteId),
                            issues: [`${transmuteId}: ${message}`],
                        },
                    ],
                ] as const) {
                    const response = await api.request(
                        `https://poe.boats/api/v1/crafting${path}`,
                        {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify(input),
                        },
                        { runtime },
                    );
                    expect(response.status, name).toBe(200);
                    expect(await response.json()).toEqual(expected);
                    const rpc = RpcSchema.parse(
                        await (await mcp("tools/call", { name, arguments: input })).json(),
                    );
                    const result = CallToolResultSchema.parse(rpc.result);
                    expect(result.isError).not.toBe(true);
                    expect(result.structuredContent, name).toEqual(expected);
                }
                const unavailableGraph = markExchangePriceUnavailable(bound, transmuteId);
                const calculation = { graph: unavailableGraph, options: { estimateIterations: 1 } };
                const calculateResponse = await api.request(
                    "https://poe.boats/api/v1/crafting/graph/calculate",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(calculation),
                    },
                    { runtime },
                );
                expect(calculateResponse.status).toBe(400);
                expect(await calculateResponse.json()).toMatchObject({
                    error: expect.stringContaining("exchange price is unavailable"),
                });
                const calculateRpc = RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "calculate_crafting_graph",
                            arguments: calculation,
                        })
                    ).json(),
                );
                const calculateResult = CallToolResultSchema.parse(calculateRpc.result);
                expect(calculateResult.isError).toBe(true);
                expect(JSON.stringify(calculateResult.content)).toContain(
                    "exchange price is unavailable",
                );
                const invalid = { graph, id: transmuteId, quote: { ...quote, league: "Other" } };
                expect(
                    (
                        await api.request(
                            "https://poe.boats/api/v1/crafting/market/exchange/bind",
                            {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify(invalid),
                            },
                            { runtime },
                        )
                    ).status,
                ).toBe(400);
                const rpc = RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "bind_crafting_exchange_price",
                            arguments: invalid,
                        })
                    ).json(),
                );
                expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
            }
            // Both games over both transports run just under the 5 s default on CI runners.
        },
        30_000,
    );

    it("passes separate request timing collectors through HTTP and MCP without changing results", async () => {
        const input = {
            item: createCraftingItemQuery(fixtureEngine).record(firstItem),
            requirements: { format: 1, game: "poe1", groups: [] },
            realm: "pc",
            league: "Standard",
            currency: "chaos",
        };
        const expected = { candidates: [], truncated: false, message: null };
        const lookup = vi
            .spyOn(craftingMarketQueries, "findCraftingMarketPrices")
            .mockImplementation(async (_db, _input, _cohortId, timing) => {
                await Promise.resolve();
                timing?.add("equipment_db", 25);
                return expected;
            });
        const httpTiming = new ServerTiming();
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/market/cohorts",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime: async () => ({ ...context, timing: httpTiming }) },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const mcpTiming = new ServerTiming();
        const rpcResponse = await handleMcpRequest(
            new Request("https://poe.boats/mcp", {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    accept: "application/json, text/event-stream",
                },
                body: JSON.stringify({
                    jsonrpc: "2.0",
                    id: 1,
                    method: "tools/call",
                    params: { name: "find_crafting_item_prices", arguments: input },
                }),
            }),
            async () => ({ ...context, timing: mcpTiming }),
        );
        const result = CallToolResultSchema.parse(RpcSchema.parse(await rpcResponse.json()).result);
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toEqual(expected);
        expect(lookup.mock.calls.map((call) => call[3])).toEqual([httpTiming, mcpTiming]);
        expect(httpTiming.toString()).toBe("equipment_db;dur=25.0");
        expect(mcpTiming.toString()).toBe(httpTiming.toString());
    });

    it.each(
        cohortPolicies.flatMap((policy) =>
            [
                "find_crafting_item_prices",
                "get_crafting_item_price_history",
                "bind_crafting_item_price",
                "refresh_crafting_item_prices",
            ].map((operation) => ({ policy, operation })),
        ),
    )("shares $policy cohort $operation through HTTP and MCP", async ({ policy, operation }) => {
        const { graph, candidate, window } = cohortPricingFixture(policy);
        const node = graph.nodes[0]!;
        if (node.kind !== "acquire" || node.alternatives[0]?.kind !== "purchase")
            throw new Error("Fixture");
        const item = node.alternatives[0].item;
        const lookup = { candidates: [candidate], truncated: false, message: null };
        const history = { history: [candidate.latest], nextBefore: null };
        const findPrices = vi
            .spyOn(craftingMarketQueries, "findCraftingMarketPrices")
            .mockResolvedValue(lookup);
        vi.spyOn(craftingMarketQueries, "craftingMarketHistory").mockResolvedValue(history);
        const bound = bindCohortPurchasePrice(graph, fixtureEngine, "base", "buy", candidate);
        if (policy === "exchange-v1" || policy === "chrome") {
            const binding = livePurchasePrices(bound)[0]!;
            expect(binding.alternative.price).toMatchObject({ amount: 2000, confidence: null });
            expect(binding.reference).toMatchObject({
                conversion: "exchange-v1",
                exchange: candidate.exchange,
            });
        }
        const cases = [
            [
                "find_crafting_item_prices",
                "/market/cohorts",
                {
                    item: createCraftingItemQuery(fixtureEngine).record(item),
                    requirements: graph.nodes[0]!.output,
                    realm: "pc",
                    league: "Standard",
                    currency: "chaos",
                    window,
                    assumption: candidate.assumption,
                    sourcePreparation: candidate.sourcePreparation,
                    conversion: candidate.conversion,
                },
                lookup,
            ],
            [
                "get_crafting_item_price_history",
                "/market/history",
                {
                    realm: "pc",
                    league: "Standard",
                    cohortId: candidate.definition.id,
                },
                history,
            ],
            [
                "bind_crafting_item_price",
                "/market/bind",
                { graph, nodeId: "base", alternativeId: "buy", candidate },
                { graph: bound },
            ],
            [
                "refresh_crafting_item_prices",
                "/market/refresh",
                { graph: bound },
                { graph: bound, issues: [] },
            ],
        ] as const;
        const [name, path, input, expected] = cases.find(([name]) => name === operation)!;
        const response = await api.request(
            `https://poe.boats/api/v1/crafting${path}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status, name).toBe(200);
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (await mcp("tools/call", { name, arguments: input })).json(),
        );
        const result = CallToolResultSchema.parse(rpc.result);
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent, name).toEqual(expected);
        expect(findPrices.mock.calls.map(([, input]) => input.conversion)).toEqual(
            operation === "find_crafting_item_prices" ||
                operation === "refresh_crafting_item_prices"
                ? [candidate.conversion, candidate.conversion]
                : [],
        );
        expect(findPrices.mock.calls.map(([, input]) => input.sourcePreparation)).toEqual(
            operation === "find_crafting_item_prices" ||
                operation === "refresh_crafting_item_prices"
                ? [candidate.sourcePreparation, candidate.sourcePreparation]
                : [],
        );
    });

    it.each(
        cohortPolicies.flatMap((policy) =>
            [
                "scope",
                "starting-state",
                ...(policy === undefined ? ["ambiguous-base"] : []),
                ...(policy === "exchange-v1" || policy === "chrome"
                    ? ["consent", "hour", "currency"]
                    : []),
            ].map((failure) => ({
                policy,
                failure,
            })),
        ),
    )(
        "refuses $policy cohort binding with invalid $failure through HTTP and MCP",
        async ({ policy, failure }) => {
            const { graph, candidate } = cohortPricingFixture(policy);
            if (failure === "scope") {
                if (policy === "display-equivalent-v1") delete candidate.assumption;
                else graph.league = "Other";
            } else if (failure === "starting-state") {
                candidate.definition.query.groups[0]!.filters =
                    candidate.definition.query.groups[0]!.filters.map((filter) =>
                        filter.kind === "rarity"
                            ? { ...filter, values: ["Normal", "Magic", "Rare"] }
                            : filter,
                    );
            } else if (failure === "ambiguous-base") {
                const node = graph.nodes[0]!;
                if (node.kind !== "acquire" || node.alternatives[0]?.kind !== "purchase")
                    throw new Error("Fixture");
                node.alternatives[0].item = fixtureEngine.createItem(
                    "Metadata/Items/Armours/Boots/BootsAtlas1",
                    86,
                );
            } else if (failure === "consent") delete candidate.conversion;
            else if (failure === "currency")
                Object.assign(candidate.exchange!, { currency: "unsupported-token" });
            else candidate.exchange!.quote.hour! -= 3600;
            const input = { graph, nodeId: "base", alternativeId: "buy", candidate };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/market/bind",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(400);
            if (failure === "starting-state")
                expect(await response.json()).toMatchObject({
                    error: expect.stringContaining("configured rarity"),
                });
            if (failure === "ambiguous-base")
                expect(await response.json()).toMatchObject({
                    error: expect.stringContaining("canonical variants"),
                });
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "bind_crafting_item_price", arguments: input })
                ).json(),
            );
            const result = CallToolResultSchema.parse(rpc.result);
            expect(result.isError).toBe(true);
            if (failure === "starting-state")
                expect(JSON.stringify(result.content)).toContain("configured rarity");
            if (failure === "ambiguous-base")
                expect(JSON.stringify(result.content)).toContain("canonical variants");
        },
    );

    it.each([
        ["poe1", "r7"],
        ["poe1", "r8"],
        ["poe2", "r7"],
        ["poe2", "r8"],
    ] as const)(
        "applies %s %s scoped prices only in engine 8 through HTTP and MCP",
        async (game, revision) => {
            const ruleset = historyIndex.revisions.find(
                (entry) => entry.game === game && entry.revision === revision,
            )!;
            const loaded = await retainedRevision(ruleset);
            const graph = retainedTransmuteGraph(ruleset, loaded.catalog);
            for (const scoped of [false, true]) {
                if (scoped)
                    graph.prices[craftingNodeCostKey("transmute", Object.keys(graph.prices)[0]!)] =
                        quote(5);
                const input = { graph, options: { estimateIterations: 1 } };
                const response = await api.request(
                    "https://poe.boats/api/v1/crafting/graph/calculate",
                    {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify(input),
                    },
                    { runtime },
                );
                const rpc = RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "calculate_crafting_graph",
                            arguments: input,
                        })
                    ).json(),
                );
                const result = CallToolResultSchema.parse(rpc.result);
                const body = await response.json();
                if (scoped && revision === "r7") {
                    expect(response.status).toBe(400);
                    expect(body).toMatchObject({
                        error: expect.stringContaining("scoped crafting prices"),
                    });
                    expect(result.isError).toBe(true);
                    expect(JSON.stringify(result.content)).toContain("scoped crafting prices");
                } else {
                    expect(response.status).toBe(200);
                    expect(body).toMatchObject({
                        result: { complete: true, meanCost: scoped ? 15 : 11 },
                    });
                    expect(result.isError).not.toBe(true);
                    expect(result.structuredContent).toEqual(body);
                }
            }
        },
    );

    it("shares cohort refresh and unusable-cohort refusals through HTTP and MCP", async () => {
        const graph = bindCohortPurchasePrice(
            marketGraph(),
            fixtureEngine,
            "base",
            "buy",
            marketCandidate,
        );
        const candidate = structuredClone(marketCandidate);
        candidate.definition.revision = "next-market";
        candidate.latest.revision = "next-market";
        candidate.latest.hour += 3600;
        candidate.latest.prices.chaos!.median = 27;
        const lookup = vi.spyOn(craftingMarketQueries, "findCraftingMarketPrices");
        for (const compatible of [true, false]) {
            candidate.covered = compatible;
            lookup.mockResolvedValue({ candidates: [candidate], truncated: false, message: null });
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/market/refresh",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ graph }),
                },
                { runtime },
            );
            expect(response.status).toBe(200);
            const result = await response.json();
            expect(result).toMatchObject({
                graph: compatible
                    ? bindCohortPurchasePrice(graph, fixtureEngine, "base", "buy", candidate)
                    : graph,
                issues: compatible ? [] : [expect.stringContaining("no usable price")],
            });
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "refresh_crafting_item_prices",
                        arguments: { graph },
                    })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(result);
        }
    });

    it("shares historical snapshots through HTTP and MCP without changing the input graph", async () => {
        vi.spyOn(craftingMarketQueries, "findCraftingMarketPrices").mockResolvedValue({
            candidates: [marketCandidate],
            truncated: false,
            message: null,
        });
        const graph = bindCohortPurchasePrice(
            marketGraph(),
            fixtureEngine,
            "base",
            "buy",
            marketCandidate,
        );
        const input = { graph, hours: [marketCandidate.latest.hour] };
        const expected = { points: [{ at: marketCandidate.latest.hour, graph, issues: [] }] };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/market/snapshots",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "get_crafting_price_snapshots", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
    });

    it("refuses excessive or invalid historical snapshot hours through HTTP and MCP", async () => {
        for (const hours of [[], [1], Array.from({ length: 25 }, (_, index) => index * 3600)]) {
            const input = { graph: marketGraph(), hours };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/market/snapshots",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(400);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "get_crafting_price_snapshots",
                        arguments: input,
                    })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
        }
    });

    it("serves the Scalar reference without requiring an operation runtime", async () => {
        const response = await api.request("https://poe.boats/api/docs");
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toContain("text/html");
        const html = await response.text();
        expect(html).toContain("<title>API Reference · POE.BOATS</title>");
        expect(html).toContain("https://cdn.jsdelivr.net/npm/@scalar/api-reference");
        expect(html).toContain('"url": "/api/openapi.json"');
    });

    it("publishes every operation with complete input and output schemas", async () => {
        const response = await api.request("https://poe.boats/api/openapi.json");
        expect(response.status).toBe(200);
        const source = await response.text();
        expect(source.length).toBeLessThan(4_000_000);
        expect(source.includes('"$ref":"#/components/schemas/ItemQuery"')).toBe(true);
        expect(source.includes('"$ref":"#/components/schemas/CraftingMethod"')).toBe(true);
        const document = DocumentSchema.parse(JSON.parse(source));
        for (const path of [
            "/api/v1/crafting/workbench/item",
            "/api/v1/crafting/workbench/item-text",
        ])
            expect(
                JSON.stringify(
                    document.paths[path]!.post!.requestBody!.content["application/json"]!.schema,
                ),
            ).toContain('"$ref":"#/components/schemas/CraftingWorkbenchItem"');
        const graphRequest = z.object({ properties: z.object({ graph: z.unknown() }) });
        for (const path of [
            "/api/v1/crafting/graph/calculate",
            "/api/v1/crafting/rulesets/correction",
            "/api/v1/crafting/rulesets/adopt",
        ])
            expect(
                JSON.stringify(
                    graphRequest.parse(
                        document.paths[path]!.post!.requestBody!.content["application/json"]!
                            .schema,
                    ).properties.graph,
                ),
            ).toContain('"$ref":"#/components/schemas/CraftingGraph"');
        const published = Object.values(document.paths).flatMap((path) => Object.values(path));
        expect(published.map((route) => route.operationId).sort()).toEqual(
            operations.map((operation) => operation.name).sort(),
        );
        expect(new Set(operations.map((operation) => operation.name)).size).toBe(operations.length);
        for (const operation of operations) {
            const route =
                document.paths[
                    `/api/v1/${operation.family}${operation.path === "/" ? "" : operation.path}`
                ]?.[operation.method] ??
                document.paths[`/api/v1/${operation.family}${operation.path}`]?.[operation.method];
            expect(route, operation.name).toBeDefined();
            expect(route.responses[200].content["application/json"].schema).toBeDefined();
            if (operation.method === "post")
                expect(route.requestBody?.content["application/json"].schema).toBeDefined();
            expect(
                () => z.toJSONSchema(operation.input, { io: "input" }),
                operation.name,
            ).not.toThrow();
            expect(() => z.toJSONSchema(operation.output), operation.name).not.toThrow();
        }
    });

    it("speaks MCP initialization and advertises the same tools with matching schemas", async () => {
        const initialized = await mcp("initialize", {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "test", version: "1" },
        });
        const initializedBody = RpcSchema.parse(await initialized.json());
        expect(initializedBody.result, JSON.stringify(initializedBody)).toBeDefined();
        expect(InitializeResultSchema.parse(initializedBody.result).serverInfo.name).toBe(
            "poe-boats",
        );
        const response = await mcp("tools/list", {}, true);
        expect(response.status).toBe(200);
        const result = ListToolsResultSchema.parse(RpcSchema.parse(await response.json()).result);
        expect(result.tools.map((tool: { name: string }) => tool.name).sort()).toEqual(
            operations.map((operation) => operation.name).sort(),
        );
        for (const tool of result.tools) {
            expect(tool.inputSchema.type).toBe("object");
            expect(tool.outputSchema?.type).toBe("object");
            expect(tool.annotations?.readOnlyHint).toBe(
                operations.find((operation) => operation.name === tool.name)?.readOnly,
            );
        }
        const anonymous = ListToolsResultSchema.parse(
            RpcSchema.parse(await (await mcp("tools/list")).json()).result,
        );
        expect(anonymous.tools.some((tool) => tool.name === "get_account")).toBe(false);
    });

    it.each([
        ["calculate_recipe_scenario", { inputCost: 10, outputValue: 18, buffer: 5 }],
        [
            "create_item_query",
            {
                item: normalizeApiItem("poe1", "stash", {
                    baseType: "Iron Ring",
                    ilvl: 86,
                    identified: true,
                }),
                selection: { modifiers: false },
            },
        ],
        [
            "build_crafting_trade_search",
            {
                query: itemQuerySchema.parse({
                    game: "poe2",
                    groups: [
                        {
                            type: "and",
                            filters: [{ kind: "range", field: "ilvl", value: { min: 80 } }],
                        },
                    ],
                }),
                ruleset: rulesetReference(
                    historyIndex.revisions.find(
                        (entry) => entry.game === "poe2" && entry.revision === "r3",
                    )!,
                ),
                league: "Standard",
            },
        ],
        [
            "build_crafting_trade_search",
            {
                query: graphFixture().nodes[0]!.output,
                ruleset: graphFixture().ruleset,
                league: "Standard",
            },
        ],
        [
            "calculate_crafting_graph",
            {
                graph: conditionalTransmuteGraph("poe1"),
                options: { estimateIterations: 1, workLimit: 1000 },
            },
        ],
        [
            "calculate_crafting_graph",
            {
                graph: conditionalTransmuteGraph("poe2"),
                options: { estimateIterations: 1, workLimit: 1000 },
            },
        ],
        [
            "list_non_native_essences",
            { game: "poe1", ruleset: graphFixture().ruleset, item: firstItem },
        ],
        [
            "edit_crafting_graph",
            {
                graph: graphFixture(),
                command: { action: "connect", targetId: "combine", inputId: "left", source: "b" },
            },
        ],
        [
            "create_crafting_graph_from_item",
            {
                game: "poe1",
                ruleset: graphFixture().ruleset,
                item: firstItem,
                name: "Donor process",
                price: quote(10),
            },
        ],
        [
            "create_crafting_graph_from_method",
            {
                game: "poe1",
                ruleset: graphFixture().ruleset,
                item: firstItem,
                name: "Prepared recombination",
                price: quote(10),
                method: {
                    kind: "recombine",
                    id: "recombine",
                    donor: { id: "other", name: "Other donor", item: firstItem },
                },
                prices: { "donor:other": quote(15), "service:recombine": quote(2) },
            },
        ],
        [
            "replace_crafting_purchase_item",
            {
                graph: graphFixture(),
                nodeId: "a",
                alternativeId: "buy",
                expectedItem: firstItem,
                item: { ...firstItem, quality: 20 },
            },
        ],
        [
            "calculate_crafting_graph",
            { graph: graphFixture(), options: { estimateIterations: 3, workLimit: 1000 } },
        ],
        [
            "match_crafting_item",
            {
                item: normalizeApiItem("poe1", "stash", { baseType: "Iron Ring", ilvl: 86 }),
                query: itemQuerySchema.parse({
                    game: "poe1",
                    groups: [{ type: "and", filters: [{ kind: "mod", ids: ["unknown-mod"] }] }],
                }),
            },
        ],
        ["calculate_recombinator", parseRecombinatorDraft(exampleRecombinatorDraft)],
        [
            "match_crafting_item",
            {
                item: normalizeApiItem(
                    "poe1",
                    "stash",
                    { baseType: "Slink Gloves", ilvl: 86 },
                    {
                        modifiers: [
                            {
                                possibleIds: ["temple", "legacy-temple"],
                                side: "suffix",
                                fractured: false,
                                crafted: false,
                            },
                        ],
                    },
                ),
                query: itemQuerySchema.parse({
                    game: "poe1",
                    groups: [
                        {
                            type: "and",
                            filters: [{ kind: "mod", ids: ["temple", "legacy-temple"] }],
                        },
                    ],
                }),
            },
        ],
        ["get_idol_catalog", {}],
        [
            "describe_simple_crafting_method",
            {
                graph: graphFixture(),
                method: { kind: "currency", id: transmuteId },
                item: firstItem,
            },
        ],
        [
            "configure_simple_crafting_outcome",
            {
                graph: conditionalTransmuteGraph("poe1"),
                nodeId: "transmute",
                goal: { kind: "once" },
            },
        ],
        ["list_idol_modifiers", { locale: "en" }],
        ["get_recombinator_catalog", {}],
        ["list_crafting_rulesets", { game: "poe1" }],
        ["get_crafting_correction", { graph: graphFixture() }],
        [
            "edit_crafting_workspace",
            {
                state: workspaceFixture(),
                command: { action: "closeProject", projectId: graphFixture().id },
            },
        ],
        [
            "export_crafting_bundle",
            { state: workspaceFixture(), selection: { kind: "build", id: "build" } },
        ],
        ["freeze_crafting_build", { state: workspaceFixture(), buildId: "build" }],
        ["adopt_crafting_ruleset", { graph: graphFixture(), era: "3.29", revision: "r1" }],
        ["list_vendor_recipes", { game: "1" }],
        ["list_unique_idols", { locale: "en" }],
        ["search_idol_modifiers", { query: "scarab", bases: ["minor"] }],
        ["list_recombinator_bases", {}],
        ["list_preparation_recipes", { bases: catalogFixture.bases, kind: "bench" }],
        ["edit_favorite_modifiers", { favorites: ["one"], modId: "one", action: "toggle" }],
        ["update_trade_settings", { updates: { maxWeight: 100 } }],
    ])("%s gives the same result through HTTP and MCP", async (name, input) => {
        if (
            name === "create_crafting_graph_from_item" ||
            name === "create_crafting_graph_from_method"
        )
            vi.spyOn(crypto, "randomUUID").mockReturnValue("00000000-0000-4000-8000-000000000001");
        const operation = operations.find((entry) => entry.name === name)!;
        const query =
            operation.method === "get"
                ? `?${new URLSearchParams(input as Record<string, string>)}`
                : "";
        const request = new Request(
            `https://poe.boats/api/v1/${operation.family}${operation.path}${query}`,
            operation.method === "get"
                ? {}
                : {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify(input),
                  },
        );
        const response = await api.fetch(request, { runtime });
        expect(response.status).toBe(200);
        const apiResult = await response.json();
        const rpc = RpcSchema.parse(
            await (await mcp("tools/call", { name, arguments: input })).json(),
        );
        expect(rpc.result, JSON.stringify(rpc)).toBeDefined();
        const result = CallToolResultSchema.parse(rpc.result);
        expect(result.isError).not.toBe(true);
        expect(result.structuredContent).toEqual(apiResult);
        expect(operation.output.safeParse(apiResult).success).toBe(true);
        if (name === "calculate_recipe_scenario")
            expect(apiResult).toEqual({
                result: calculateRecipeScenario({ inputCost: 10, outputValue: 18, buffer: 5 }),
            });
        if (name === "calculate_recombinator")
            expect(apiResult).toEqual({
                results: calculateRecombinatorPlan(
                    parseRecombinatorDraft(exampleRecombinatorDraft),
                ),
            });
        if (
            name === "calculate_crafting_graph" &&
            "graph" in input &&
            input.graph.name === graphFixture().name
        )
            expect(apiResult).toEqual({
                result: calculateCraftingGraph(craftingCatalog, graphFixture(), {
                    estimateIterations: 3,
                    workLimit: 1000,
                }),
            });
    });

    it.each(["poe1", "poe2"] as const)(
        "creates %s pasted-item queries through both transports",
        async (game) => {
            const ruleset = historyIndex.revisions.find(
                (entry) => entry.game === game && entry.revision === "r3",
            )!;
            const loaded = await retainedRevision(ruleset);
            const engine = new CraftingEngine(craftingCatalogSchema.parse(loaded.catalog));
            const base = Object.entries(engine.catalog.bases).find(
                ([, entry]) => entry.item_class === "Body Armour" && entry.drop_level === 1,
            )![0];
            const text = exportCraftingItemText(engine, engine.createItem(base, 86));
            const input = { game, ruleset: rulesetReference(ruleset), text };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/items/query-from-text",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(200);
            const result = craftingItemQueryTextResultSchema.parse(await response.json());
            expect(result.matches[0]!.query.groups[0]!.filters).toContainEqual({
                kind: "base",
                field: "baseId",
                values: [base],
            });
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "create_item_queries_from_text",
                        arguments: input,
                    })
                ).json(),
            );
            const tool = CallToolResultSchema.parse(rpc.result);
            expect(tool.isError).not.toBe(true);
            expect(tool.structuredContent).toEqual(result);
        },
    );

    it("refuses unresolved item text through both transports", async () => {
        const input = { game: "poe1", ruleset: graphFixture().ruleset, text: "Not an item" };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/items/query-from-text",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "create_item_queries_from_text", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
    });

    it("refuses a trade query with the wrong game's crafting revision through HTTP and MCP", async () => {
        const input = {
            query: itemQuerySchema.parse({ game: "poe2" }),
            ruleset: graphFixture().ruleset,
            league: "Standard",
        };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/items/trade",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "build_crafting_trade_search", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
    });

    it("refuses invalid NNN source items through HTTP and MCP", async () => {
        const input = {
            game: "poe1",
            ruleset: graphFixture().ruleset,
            item: { ...firstItem, baseId: "missing" },
        };
        const response = await api.request(
            "https://poe.boats/api/v1/crafting/items/nnn-essences",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "list_non_native_essences", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
    });

    it("authenticates account routes before parsing invalid input", async () => {
        const response = await api.request(
            "https://poe.boats/api/v1/sets/create",
            { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" },
            { runtime },
        );
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "Authentication required." });
    });

    it.each([
        [
            "create_crafting_graph_from_preset",
            "/graph/from-preset",
            { game: "poe2", ruleset: graphFixture().ruleset, presetId: "tailwind-boots" },
        ],
        [
            "configure_simple_crafting_outcome",
            "/graph/simple-outcome",
            {
                graph: conditionalTransmuteGraph("poe1"),
                nodeId: "transmute",
                goal: { kind: "minimum", field: "memoryStrands", value: 70 },
            },
        ],
        [
            "create_crafting_graph_from_preset",
            "/graph/from-preset",
            { game: "poe1", ruleset: graphFixture().ruleset, presetId: "suppression-chest" },
        ],
        [
            "edit_crafting_graph",
            "/graph/edit",
            {
                graph: graphFixture(),
                command: {
                    action: "connect",
                    targetId: "combine",
                    inputId: "left",
                    source: "combine",
                },
            },
        ],
        [
            "edit_crafting_graph",
            "/graph/edit",
            { graph: graphFixture(), command: { action: "removeNode", nodeId: "a" } },
        ],
        [
            "create_crafting_graph_from_item",
            "/graph/from-item",
            {
                game: "poe1",
                ruleset: graphFixture().ruleset,
                item: { ...firstItem, baseId: "missing" },
                name: "Invalid item",
            },
        ],
        [
            "replace_crafting_purchase_item",
            "/graph/purchase-item",
            {
                graph: graphFixture(),
                nodeId: "a",
                alternativeId: "buy",
                expectedItem: { ...firstItem, quality: 20 },
                item: firstItem,
            },
        ],
        [
            "replace_crafting_purchase_item",
            "/graph/purchase-item",
            {
                graph: graphFixture(),
                nodeId: "a",
                alternativeId: "buy",
                expectedItem: firstItem,
                item: { ...firstItem, baseId: "missing" },
            },
        ],
        [
            "create_crafting_graph_from_method",
            "/graph/from-method",
            {
                game: "poe1",
                ruleset: graphFixture().ruleset,
                item: firstItem,
                name: "Missing donor",
                method: { kind: "recombine", id: "recombine" },
            },
        ],
        [
            "create_crafting_graph_from_method",
            "/graph/from-method",
            {
                game: "poe1",
                ruleset: { ...graphFixture().ruleset, engine: "unknown" },
                item: firstItem,
                name: "Altered pin",
                method: { kind: "recombine", id: "recombine" },
            },
        ],
    ])("refuses invalid authoring through %s and HTTP: %j", async (name, path, input) => {
        const response = await api.request(
            `https://poe.boats/api/v1/crafting${path}`,
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        const rpc = RpcSchema.parse(
            await (await mcp("tools/call", { name, arguments: input })).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
    });

    it.each([
        [{ action: "updateProject", graph: graphFixture(), expectedRevision: 1 }, 409],
        [{ action: "deleteProject", projectId: graphFixture().id }, 409],
        [{ action: "removeMember", buildId: "build", memberId: "foreign" }, 400],
    ])(
        "refuses conflicting or foreign workspace edits through both transports: %j",
        async (command, status) => {
            const input = { state: workspaceFixture(), command };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/workspace/edit",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(status);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "edit_crafting_workspace", arguments: input })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
        },
    );

    it("documents crafting method choices despite their preprocessing guard", () => {
        const schema = z.toJSONSchema(craftingMethodSchema, { io: "input" });
        // Its `id` puts the definition under `$defs`, as it is wherever an operation nests it.
        expect(schema.$defs?.CraftingMethod?.oneOf).toBeDefined();
        expect(JSON.stringify(schema)).toContain('"recombine"');
    });

    it.each(["catalog", "ports", "budget", "condition-game", "condition-revision"])(
        "refuses an invalid graph %s through both transports",
        async (failure) => {
            const graph = graphFixture();
            if (failure === "catalog") graph.ruleset.craftingSha256 = "0".repeat(64);
            if (failure === "ports")
                graph.nodes.find((node) => node.kind === "craft")!.inputs.pop();
            if (failure.startsWith("condition-")) {
                graph.nodes.find((node) => node.kind === "craft")!.applyWhen =
                    itemQuerySchema.parse({
                        game: failure === "condition-game" ? "poe2" : "poe1",
                    });
                if (failure === "condition-revision")
                    graph.ruleset = rulesetReference(
                        historyIndex.revisions.find(
                            (entry) => entry.game === "poe1" && entry.revision === "r4",
                        )!,
                    );
            }
            const input = { graph, options: { workLimit: failure === "budget" ? 100_001 : 100 } };
            const response = await api.request(
                "https://poe.boats/api/v1/crafting/graph/calculate",
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(input),
                },
                { runtime },
            );
            expect(response.status).toBe(400);
            const rpc = RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "calculate_crafting_graph", arguments: input })
                ).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).isError).toBe(true);
        },
    );

    it("preserves prepared donor options through HTTP and MCP draft parsing", async () => {
        const draft = structuredClone(exampleRecombinatorDraft);
        draft.steps[0].leftPreparation = "donor";
        draft.steps[0].rightPreparation = "donor";
        draft.steps[0].leftKeepInputMods = true;
        draft.steps[0].rightKeepInputMods = false;
        const catalog = {
            ...catalogFixture,
            recipes: [
                {
                    id: "donor",
                    name: "Essence donor",
                    kind: "essence" as const,
                    mod: "Armour1",
                    itemClasses: ["Body Armour"],
                    cost: [],
                },
            ],
        };
        const input = { draft, catalog };
        const expected = { plan: parseRecombinatorDraft(draft, catalog) };
        expect(expected.plan.steps[0].leftPreparation?.keepInputMods).toBe(true);
        expect(expected.plan.steps[0].rightPreparation?.keepInputMods).toBe(false);
        const response = await api.request(
            "https://poe.boats/api/v1/recombinator/draft",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "resolve_recombinator_draft",
                    arguments: input,
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
    });

    it("returns volume-qualified arbitrage through HTTP and MCP", async () => {
        const input = {
            snapshot: {
                game: "1",
                league: "Standard",
                fetchedAt: "2026-11-24T00:00:00.000Z",
                unavailableCategories: [],
                quotes: {
                    "clear-oil": { value: 1, units24h: 12 },
                    "sepia-oil": { value: 6, units24h: 3 },
                    "amber-oil": { value: 80, units24h: 2 },
                },
            },
            options: {
                ...DEFAULT_ARBITRAGE_OPTIONS,
                minimumInputUnits24h: 12,
                minimumOutputUnits24h: 3,
            },
        };
        const http = await api.request(
            "https://poe.boats/api/v1/arbitrage/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(http.status).toBe(200);
        const result = await http.json();
        expect(result).toMatchObject({
            bestRoi: 100,
            lowVolumeCount: 1,
            opportunities: [{ inputUnits24h: 12, outputUnits24h: 3, batches24h: 3, roi: 100 }],
        });
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "calculate_arbitrage",
                    arguments: input,
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(result);

        const invalid = { ...input, options: { ...input.options, minimumOutputUnits24h: -1 } };
        const rejected = await api.request(
            "https://poe.boats/api/v1/arbitrage/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(invalid),
            },
            { runtime },
        );
        expect(rejected.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "calculate_arbitrage", arguments: invalid })
            ).json(),
        );
        expect(
            (invalidRpc.result && CallToolResultSchema.parse(invalidRpc.result).isError) ||
                invalidRpc.error,
        ).toBeTruthy();
    });

    it("rejects invalid inputs without leaking internal failures", async () => {
        const response = await api.request(
            "https://poe.boats/api/v1/arbitrage/scenario",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ inputCost: -1, outputValue: 5, buffer: 0 }),
            },
            { runtime },
        );
        expect(response.status).toBe(400);
        expect(
            z
                .object({ issues: z.array(z.object({ path: z.string() })) })
                .parse(await response.json()).issues[0].path,
        ).toBe("inputCost");
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "calculate_recipe_scenario",
                    arguments: { inputCost: -1, outputValue: 5, buffer: 0 },
                })
            ).json(),
        );
        expect(
            (rpc.result && CallToolResultSchema.parse(rpc.result).isError) || rpc.error,
        ).toBeTruthy();
    });

    it("rejects cross-origin requests, oversized bodies, and unsupported methods", async () => {
        const response = await api.request(
            "https://poe.boats/api/v1/sets/create",
            { method: "POST", headers: { origin: "https://evil.example" } },
            { runtime },
        );
        expect(response.status).toBe(403);
        const large = await api.request(
            "https://poe.boats/api/v1/arbitrage/scenario",
            { method: "POST", body: "x".repeat(1024 * 1024 + 1) },
            { runtime },
        );
        expect(large.status).toBe(413);
        const wrongMethod = await api.request(
            "https://poe.boats/api/v1/arbitrage/scenario",
            {},
            { runtime },
        );
        expect(wrongMethod.status).toBe(405);
        expect(wrongMethod.headers.get("Allow")).toBe("POST");
        expect((await handleMcpRequest(new Request("https://poe.boats/mcp"), runtime)).status).toBe(
            405,
        );
    });
});

describe("planner shared operations", () => {
    const idol = {
        id: "idol",
        baseType: "minor" as const,
        itemLevel: 80,
        rarity: "rare" as const,
        prefixes: [],
        suffixes: [],
    };
    function populated(): StorageData {
        const set = newPlannerSet("Example", "set");
        set.inventory = [{ id: "inventory", idol, source: "manual", importedAt: 0, usageCount: 1 }];
        set.placements = [
            { id: "placement", inventoryIdolId: "inventory", position: { x: 1, y: 1 } },
        ];
        return { version: STORAGE_VERSION, sets: [set], activeSetId: set.id };
    }
    it("duplicates inventory and placement references together", () => {
        const result = editPlanner({
            state: populated(),
            command: { action: "duplicate", setId: "set" },
        });
        const copy = result.state.sets[1];
        expect(copy.placements[0].inventoryIdolId).toBe(copy.inventory[0].id);
        expect(copy.inventory[0].id).not.toBe("inventory");
        expect(copy.inventory[0].usageCount).toBe(1);
    });
    it("detects duplicate shares and remaps references when a second copy is requested", () => {
        const state = populated();
        const shared = {
            version: 1 as const,
            set: state.sets[0],
            idols: state.sets[0].inventory,
            createdAt: 0,
        };
        expect(importPlannerShare({ state, shared }).duplicateSetId).toBe("set");
        const result = importPlannerShare({ state, shared, force: true });
        const imported = result.state.sets[1];
        expect(imported.id).toBe(result.importedSetId);
        expect(imported.inventory[0].source).toBe("shared");
        expect(imported.placements[0].inventoryIdolId).toBe(imported.inventory[0].id);
    });
    it("honors the picker limits and grid unlock rules", () => {
        const state = populated();
        const scarab = SCARABS.find((item) => item.limit === 1)!;
        const first = editPlanner({
            state,
            command: { action: "setSlot", setId: "set", slotIndex: 0, scarabId: scarab.id },
        });
        expect(() =>
            editPlanner({
                state: first.state,
                command: { action: "setSlot", setId: "set", slotIndex: 1, scarabId: scarab.id },
            }),
        ).toThrow("limit");
        const imbued = MAP_CRAFTING_OPTIONS.find((option) => option.imbued)!;
        expect(() =>
            editPlanner({
                state,
                command: { action: "setCraft", setId: "set", craftingOptionId: imbued.id },
            }),
        ).toThrow("unavailable");
        state.sets[0].unlockedConditions = [];
        expect(() =>
            editPlanner({
                state,
                command: {
                    action: "move",
                    setId: "set",
                    placementId: "placement",
                    position: MAP_DEVICE_UNLOCKS[0].positions[0],
                },
            }),
        ).toThrow("Cannot place");
    });
    it("refuses cross-set children and blocked or duplicate placements", () => {
        const state = populated();
        expect(() =>
            editPlanner({
                state,
                command: { action: "removeIdols", setId: "set", ids: ["other-set-idol"] },
            }),
        ).toThrow("Idol not found");
        expect(() =>
            editPlanner({
                state,
                command: {
                    action: "move",
                    setId: "set",
                    placementId: "other-set-placement",
                    position: { x: 2, y: 1 },
                },
            }),
        ).toThrow("Placement not found");
        expect(() =>
            editPlanner({
                state,
                command: {
                    action: "place",
                    setId: "set",
                    idolId: "inventory",
                    position: { x: 2, y: 1 },
                },
            }),
        ).toThrow("Cannot place");
        expect(() =>
            editPlanner({
                state,
                command: {
                    action: "move",
                    setId: "set",
                    placementId: "placement",
                    position: { x: 0, y: 0 },
                },
            }),
        ).toThrow("Cannot place");
    });
    it("removes placements with their inventory and keeps the final set", () => {
        const state = populated();
        const result = editPlanner({
            state,
            command: { action: "removeIdols", setId: "set", ids: ["inventory"] },
        });
        expect(result.state.sets[0].placements).toEqual([]);
        expect(state.sets[0].placements).toHaveLength(1);
        expect(() => editPlanner({ state, command: { action: "delete", setId: "set" } })).toThrow(
            "Keep at least one set",
        );
    });
});

it("shares market categories, search, ordering and filters across HTTP and MCP", async () => {
    const input = {
        league: "Allflame",
        category: "armour",
        order: "price-asc",
        identification: "true",
        corruption: "false",
        q: "Goathide",
        currency: "chaos",
        page: 2,
    };
    const fixture = marketFixture(input);
    const query = vi.spyOn(marketQueries, "getMarketData").mockResolvedValue(fixture);
    try {
        const queryString = new URLSearchParams(
            Object.entries(input).map(([key, value]) => [key, String(value)]),
        );
        const response = await api.request(
            `https://poe.boats/api/v1/market?${queryString}`,
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        const expected = JSON.parse(JSON.stringify(fixture));
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (await mcp("tools/call", { name: "get_season_market", arguments: input })).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
        expect(query).toHaveBeenLastCalledWith(context.db, expect.objectContaining(input), "list");
        // Item lookups skip the list; the API keeps the all-categories list the web dropped.
        const itemMarket = marketFixture({ item: "Headhunter" });
        itemMarket.history[0]!.soldAgeSeconds = 156624.5;
        query.mockResolvedValueOnce(itemMarket);
        const history = await api.request(
            "https://poe.boats/api/v1/market?league=Allflame&item=Headhunter",
            {},
            { runtime },
        );
        expect(history.status).toBe(200);
        expect(await history.json()).toMatchObject({ history: [{ soldAgeSeconds: 156624.5 }] });
        expect(query).toHaveBeenLastCalledWith(
            context.db,
            expect.objectContaining({ item: "Headhunter", category: "all" }),
            "history",
        );
        const invalid = await api.request(
            "https://poe.boats/api/v1/market?category=invalid",
            {},
            { runtime },
        );
        expect(invalid.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_season_market",
                    arguments: { order: "invalid" },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(invalidRpc.result).isError).toBe(true);
        expect(query).toHaveBeenCalledTimes(3);
    } finally {
        query.mockRestore();
    }
});

it.each(["pc", "poe2"])("shares exchange ranking replays and validation for %s", async (realm) => {
    const request = {
        realm,
        league: "Test",
        days: "7",
        hour: "24",
        backtest: "yes",
        timing: "yes",
    };
    const input = rankingInput.parse(request);
    const seasons = ["One", "Two", "Three", "Test"].map((league, i) => ({
        league,
        firstHour: i * 900000,
        latestHour: (i * 250 + 249) * 3600,
    }));
    const fixture = await rankings.evaluateRanking(
        input,
        seasons,
        1000 * 3600,
        async (_league, t) => {
            const price = t % 900000 > 23 * 3600 ? 1.5 : 1;
            return new Map([
                [
                    "Metadata/Items/Currency/CurrencyRerollRare",
                    {
                        price,
                        volume: 200,
                        quote: "Metadata/Items/Currency/CurrencyModValues",
                        rate: price,
                    },
                ],
            ]);
        },
        async () =>
            new Map([["Metadata/Items/Currency/CurrencyRerollRare", [0.25, 0.21, 0.22, 0.2]]]),
    );
    expect(fixture.rows[0]?.timing?.worst).toBe(0.2);
    expect(fixture.rows[0]?.passed).toBe(true);
    const query = vi.spyOn(rankings, "getExchangeRankings").mockResolvedValue(fixture);
    try {
        const url = "https://poe.boats/api/v1/market/rankings";
        const response = await api.request(
            `${url}?${new URLSearchParams(request)}`,
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual(fixture);
        const name = "get_exchange_rankings";
        const rpc = RpcSchema.parse(
            await (await mcp("tools/call", { name, arguments: input })).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(fixture);
        expect(query).toHaveBeenLastCalledWith(context.db, input);
        expect((await api.request(`${url}?days=4`, {}, { runtime })).status).toBe(400);
        const invalid = RpcSchema.parse(
            await (await mcp("tools/call", { name, arguments: { ...input, hour: 23 } })).json(),
        );
        expect(CallToolResultSchema.parse(invalid.result).isError).toBe(true);
        expect(query).toHaveBeenCalledTimes(2);
    } finally {
        query.mockRestore();
    }
});

it.each(["pc", "poe2"])(
    "shares league overlays and rejects reversed ranges for %s",
    async (realm) => {
        const input = {
            realm,
            league: "Target",
            hour: 24,
            endHour: 25,
            itemId: "Metadata/Items/Currency/CurrencyRerollRare",
        };
        const fixture = { hours: [24, 25], series: [{ league: "Target", prices: [1, null] }] };
        const query = vi.spyOn(rankings, "getExchangeRankingChart").mockResolvedValue(fixture);
        try {
            const url = "https://poe.boats/api/v1/market/rankings/chart?";
            const params = new URLSearchParams({ ...input, hour: "24", endHour: "25" });
            const response = await api.request(url + params, {}, { runtime });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual(fixture);
            const name = "get_exchange_ranking_chart";
            const rpc = RpcSchema.parse(
                await (await mcp("tools/call", { name, arguments: input })).json(),
            );
            expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(fixture);
            expect(query).toHaveBeenLastCalledWith(context.db, input);
            params.set("hour", "26");
            expect((await api.request(url + params, {}, { runtime })).status).toBe(400);
            const invalid = RpcSchema.parse(
                await (await mcp("tools/call", { name, arguments: { ...input, hour: 26 } })).json(),
            );
            expect(CallToolResultSchema.parse(invalid.result).isError).toBe(true);
            expect(query).toHaveBeenCalledTimes(2);
        } finally {
            query.mockRestore();
        }
    },
);

it("reads an exchange item's price, trend and pair history alike over HTTP and MCP", async () => {
    const input = {
        realm: "pc",
        league: "Allflame",
        days: "30",
        itemId: "Metadata/Items/Currency/CurrencyIdentification",
    } as const;
    const fixture = marketExchangeFixture(input);
    const query = vi.spyOn(marketQueries, "getMarketExchangeItem").mockResolvedValue(fixture);
    try {
        const response = await api.request(
            `https://poe.boats/api/v1/market/exchange-item?${new URLSearchParams(input)}`,
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        const expected = JSON.parse(JSON.stringify(fixture));
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "get_season_exchange_item", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
        expect(query).toHaveBeenLastCalledWith(context.db, input);
        // Exchange item IDs are game metadata paths; anything else is refused before the query.
        const invalid = await api.request(
            "https://poe.boats/api/v1/market/exchange-item?itemId=Chaos%20Orb",
            {},
            { runtime },
        );
        expect(invalid.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_season_exchange_item",
                    arguments: { itemId: "Chaos Orb" },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(invalidRpc.result).isError).toBe(true);
        expect(query).toHaveBeenCalledTimes(2);
    } finally {
        query.mockRestore();
    }
});

it("reads the PoE 2 exchange market alike over HTTP and MCP", async () => {
    const input = { league: "Rites", category: "runes", q: "Rune", days: "7" } as const;
    const exchange = marketFixture({ category: "currency" }).exchange[0]!;
    const season = { league: "Rites", firstHour: 1_792_749_600, latestHour: 1_792_836_000 };
    const fixture = {
        filters: input,
        seasons: [season],
        season,
        unit: "divine" as const,
        priceRates: { divine: 1, exalted: 400 },
        orbRates: {
            hour: season.latestHour,
            rates: [{ from: "divine" as const, to: "exalted" as const, rate: 400 }],
        },
        uniqueItems: [{ name: "Eyes of the Runefather", base: "Venerable Defender" }],
        rows: [
            {
                ...exchange,
                itemId: "Metadata/Items/SoulCores/RuneFire",
                name: "Desert Rune",
                category: "runes" as const,
            },
        ],
    };
    const query = vi.spyOn(marketQueries, "getPoe2MarketExchange").mockResolvedValue(fixture);
    try {
        const response = await api.request(
            `https://poe.boats/api/v1/market/poe2-exchange?${new URLSearchParams(input)}`,
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        const expected = JSON.parse(JSON.stringify(fixture));
        expect(await response.json()).toEqual(expected);
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "get_poe2_season_exchange", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(expected);
        expect(query).toHaveBeenLastCalledWith(context.db, input);
        // PoE 1 categories without a PoE 2 exchange group are refused before the query.
        const invalid = await api.request(
            "https://poe.boats/api/v1/market/poe2-exchange?category=weapons",
            {},
            { runtime },
        );
        expect(invalid.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_poe2_season_exchange",
                    arguments: { category: "weapons" },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(invalidRpc.result).isError).toBe(true);
        expect(query).toHaveBeenCalledTimes(2);
    } finally {
        query.mockRestore();
    }
});

it("prices solo boss runs alike over HTTP and MCP and rejects invalid runs", async () => {
    const art = vi.spyOn(bossQueries, "findBossItemArt").mockResolvedValue(new Map());
    const calendar = vi.spyOn(bossQueries, "findBossLeagues").mockResolvedValue([
        { league: "Covens", startAt: 3000, firstListedAt: 4000, rules: [] },
        { league: "Old", startAt: 2000, firstListedAt: 5000, rules: [] },
        { league: "Older", startAt: 1000, firstListedAt: 5000, rules: [] },
        { league: "Hard event", startAt: 1000, firstListedAt: 5000, rules: ["Hardcore"] },
        { league: "SSF Old", startAt: 2000, firstListedAt: 5000, rules: [] },
        { league: "Concurrent", startAt: 3000, firstListedAt: 4000, rules: [] },
        { league: "Future", startAt: 6000, firstListedAt: 5000, rules: [] },
    ]);
    const leagues = vi.spyOn(marketQueries, "getMarketSeasons").mockResolvedValue({
        seasons: ["Covens", "Hardcore Covens", "Standard"].map((league) => ({
            league,
            firstHour: 3600,
            latestHour: 3600,
        })),
        exchangeSeasons: [],
    });
    const exchange = vi
        .spyOn(marketQueries, "getMarketExchangePrices")
        .mockImplementation(async (_, { itemIds }) => ({
            latestHour: 3600,
            prices: new Map(itemIds.map((id) => [id, { hour: 3600, price: 5, latestPrice: 5 }])),
        }));
    const stash = vi
        .spyOn(bossQueries, "findBossStashQuotes")
        .mockResolvedValue(
            new Map([["Dying Sun", { source: "stash", hour: 3600, unitChaos: 100 }]]),
        );
    try {
        const url = "https://poe.boats/api/v1/boss-rota/profits?boss=shaper&runs=";
        const response = await api.request(`${url}3`, {}, { runtime });
        expect(response.status).toBe(200);
        const market = await response.json();
        expect(market).toMatchObject({
            league: "Covens",
            chaosPerDivine: 5,
            priorLeagues: ["Old", "Older", "Standard"],
            runs: 3,
            encounters: [
                {
                    id: "shaper",
                    total: { entryChaos: 60, profitChaos: null },
                    profitChances: [1, 5, 10, 50, 100].map((runs) => ({
                        runs,
                        averageNetChaos: null,
                        pricedAverageNetChaos: expect.any(Number),
                    })),
                },
            ],
        });
        expect(exchange.mock.calls[0]?.[1].itemIds).toContain(
            "Metadata/Items/MapFragments/CurrencyShaperFragment4",
        );
        expect(exchange.mock.calls[0]?.[1].quoteId).toBe(
            "Metadata/Items/Currency/CurrencyRerollRare",
        );
        expect(stash.mock.calls[0]?.[2].map(([name]) => name)).not.toContain(
            "Fragment of the Hydra",
        );
        const call = async (runs: number) =>
            CallToolResultSchema.parse(
                RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "get_boss_rota_profits",
                            arguments: { boss: "shaper", runs },
                        })
                    ).json(),
                ).result,
            );
        expect((await call(3)).structuredContent).toEqual(market);
        expect((await api.request(`${url}0`, {}, { runtime })).status).toBe(400);
        expect((await call(0)).isError).toBe(true);
        expect(exchange).toHaveBeenCalledTimes(2);
        const quantityInput = { boss: "eater-of-worlds", eaterQuantity: 0 };
        const quantityResponse = await api.request(
            "https://poe.boats/api/v1/boss-rota/profits?boss=eater-of-worlds&eaterQuantity=0",
            {},
            { runtime },
        );
        const quantityResult = await quantityResponse.json();
        expect(quantityResult).toMatchObject({
            encounters: [
                {
                    quantityBonus: 0,
                    drops: expect.arrayContaining([
                        expect.objectContaining({
                            name: "Exceptional Eldritch Ichor",
                            quantityPerKill: 0.15,
                        }),
                    ]),
                },
            ],
        });
        const quantityCall = async (eaterQuantity: number) =>
            CallToolResultSchema.parse(
                RpcSchema.parse(
                    await (
                        await mcp("tools/call", {
                            name: "get_boss_rota_profits",
                            arguments: { ...quantityInput, eaterQuantity },
                        })
                    ).json(),
                ).result,
            );
        expect((await quantityCall(0)).structuredContent).toEqual(quantityResult);
        expect(
            (
                await api.request(
                    "https://poe.boats/api/v1/boss-rota/profits?eaterQuantity=-1",
                    {},
                    { runtime },
                )
            ).status,
        ).toBe(400);
        expect((await quantityCall(-1)).isError).toBe(true);
        const editInput = {
            boss: "shaper",
            prices: "Dying Sun=50;Fragment of the Hydra=1",
            chances: "shaper:Dying Sun=10;shaper:Shaper's Touch=47",
        };
        const editCall = async (input: Record<string, string>) =>
            CallToolResultSchema.parse(
                RpcSchema.parse(
                    await (
                        await mcp("tools/call", { name: "get_boss_rota_profits", arguments: input })
                    ).json(),
                ).result,
            );
        const editResponse = await api.request(
            `https://poe.boats/api/v1/boss-rota/profits?${new URLSearchParams(editInput)}`,
            {},
            { runtime },
        );
        const edited = await editResponse.json();
        expect(edited).toMatchObject({
            encounters: [
                {
                    entries: expect.arrayContaining([
                        expect.objectContaining({
                            name: "Fragment of the Hydra",
                            quote: { source: "custom", unitChaos: 1, marketUnitChaos: 5 },
                        }),
                    ]),
                    drops: expect.arrayContaining([
                        expect.objectContaining({
                            name: "Dying Sun",
                            quantityPerKill: 0.1,
                            ledgerQuantityPerKill: 0.02,
                            quote: { source: "custom", unitChaos: 50, marketUnitChaos: 100 },
                            valueChaos: 5,
                        }),
                    ]),
                },
            ],
        });
        expect((await editCall(editInput)).structuredContent).toEqual(edited);
        const unknown = { boss: "shaper", prices: "Mirror of Kalandra=1" };
        expect(
            (
                await api.request(
                    `https://poe.boats/api/v1/boss-rota/profits?${new URLSearchParams(unknown)}`,
                    {},
                    { runtime },
                )
            ).status,
        ).toBe(400);
        expect((await editCall(unknown)).isError).toBe(true);
        for (const [league, priorLeagues] of [
            ["Hardcore Covens", ["Hard event", "Hardcore"]],
            ["Standard", []],
        ] as const) {
            const read = await api.request(
                `${url}1&league=${encodeURIComponent(league)}`,
                {},
                { runtime },
            );
            expect(await read.json()).toMatchObject({ league, priorLeagues });
        }
    } finally {
        art.mockRestore();
        calendar.mockRestore();
        leagues.mockRestore();
        stash.mockRestore();
        exchange.mockRestore();
    }
});

it("serves the static companion reference to anonymous HTTP and MCP readers", async () => {
    const response = await api.request(
        "https://poe.boats/api/v1/game-data/poe2/tamed-beasts",
        {},
        { runtime },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(listTamedBeasts());
    const reply = await mcp("tools/call", { name: "list_poe2_tamed_beasts", arguments: {} });
    const tool = CallToolResultSchema.parse(RpcSchema.parse(await reply.json()).result);
    expect(tool.structuredContent).toEqual(listTamedBeasts());
    for (const act of ["2", "9"]) {
        const args = { act, q: "Deshar" };
        const filtered = await api.request(
            `https://poe.boats/api/v1/game-data/poe2/tamed-beasts?${new URLSearchParams(args)}`,
            {},
            { runtime },
        );
        const reply = await mcp("tools/call", { name: "list_poe2_tamed_beasts", arguments: args });
        const result = CallToolResultSchema.parse(RpcSchema.parse(await reply.json()).result);
        if (act === "2") {
            expect(result.structuredContent).toEqual(await filtered.json());
            expect(result.structuredContent).toEqual(listTamedBeasts({ act, q: "Deshar" }));
        } else {
            expect(filtered.status).toBe(400);
            expect(result.isError).toBe(true);
        }
    }
});

it("serves the same PoE 2 route scan over HTTP and MCP and rejects impossible budgets", async () => {
    const leagues = vi
        .spyOn(marketQueries, "getMarketExchangeLeagues")
        .mockResolvedValue(["Standard"]);
    const ex = exchangeCurrencyId("exalted")!;
    const chaos = exchangeCurrencyId("chaos")!;
    const divine = exchangeCurrencyId("divine")!;
    const groups = vi
        .spyOn(exchangeQueries, "exchangeSnapshotGroups")
        .mockImplementation(async (_db, scope, [from, to]) => {
            expect(scope).toEqual({ realm: "poe2", league: "Standard" });
            expect(to - from).toBe(5 * 3600);
            return [
                { marketId: `${ex}|${chaos}`, hours: [[to, 1000, 2000, null, null, null, null]] },
                {
                    marketId: `${divine}|${chaos}`,
                    hours: [[to, 100, 2000, null, null, null, null]],
                },
                { marketId: `${divine}|${ex}`, hours: [[to, 100, 1500, null, null, null, null]] },
            ];
        });
    try {
        for (const amount of [100, -1]) {
            const response = await api.request(
                `https://poe.boats/api/v1/arbitrage/poe2/exchange?amount=${amount}&minWins=1&buffer=0`,
                {},
                { runtime },
            );
            const reply = await mcp("tools/call", {
                name: "get_poe2_exchange_routes",
                arguments: { amount, minWins: 1, buffer: 0 },
            });
            const result = CallToolResultSchema.parse(RpcSchema.parse(await reply.json()).result);
            if (amount > 0) {
                expect(response.status).toBe(200);
                expect(result.structuredContent).toEqual(await response.json());
                expect(result.structuredContent).toMatchObject({
                    league: "Standard",
                    total: 1,
                    routes: [{ gain: 50, wins: 1 }],
                    orbRates: {
                        rates: expect.arrayContaining([
                            { from: "divine", to: "chaos", rate: 20 },
                            { from: "chaos", to: "divine", rate: 0.05 },
                        ]),
                    },
                });
            } else {
                expect(response.status).toBe(400);
                expect(result.isError).toBe(true);
            }
        }
        expect(groups).toHaveBeenCalledTimes(2);
    } finally {
        groups.mockRestore();
        leagues.mockRestore();
    }
});

it("serves the collector gallery and validates its filters over HTTP and MCP", async () => {
    const rates = vi.spyOn(rateQueries, "marketRateSnapshots").mockResolvedValue([]);
    const hours = vi.spyOn(collectorQueries, "findCollectorHours").mockResolvedValue([
        {
            asset: "2DItems/Armours/Shields/DemigodsShield",
            hour: 3600,
            prices: { mirror: { count: 1, min: 7, median: 7, max: 7 } },
            likelySales: 2,
        },
    ]);
    const search = async (filters: Record<string, string>) => {
        const args = { q: "Beacon", ...filters };
        const response = await api.request(
            `https://poe.boats/api/v1/collectors/items?${new URLSearchParams(args)}`,
            {},
            { runtime },
        );
        const tool = CallToolResultSchema.parse(
            RpcSchema.parse(
                await (
                    await mcp("tools/call", {
                        name: "list_collector_items",
                        arguments: args,
                    })
                ).json(),
            ).result,
        );
        return { response, tool };
    };
    const { response, tool } = await search({
        collection: "demigod",
        rarity: "unique",
        sort: "price-asc",
    });
    expect(response.status).toBe(200);
    const gallery = await response.json();
    expect(gallery).toMatchObject({
        marketAvailable: true,
        items: [
            {
                name: "Demigod's Beacon",
                rarity: "unique",
                lowestAsk: { currency: "mirror", amount: 7 },
                artworks: [
                    {
                        market: {
                            ask: { hour: 3600, prices: [{ currency: "mirror", amount: 7 }] },
                            likelySales30d: 2,
                        },
                    },
                    { market: null, historicalAsk: { date: "2026-03-31", mirrors: 99 } },
                ],
            },
        ],
    });
    expect(tool.structuredContent).toEqual(gallery);
    const season = await search({ q: "Emberwake", collection: "demigod", sort: "price-desc" });
    const historical = await season.response.json();
    expect(historical).toMatchObject({
        items: [{ lowestAsk: { currency: "mirror", amount: 99 } }],
    });
    expect(season.tool.structuredContent).toEqual(historical);
    for (const key of ["collection", "sort", "rarity"]) {
        const invalid = await search({ [key]: "unknown" });
        expect(invalid.response.status).toBe(400);
        expect(invalid.tool.isError).toBe(true);
    }
    rates.mockRestore();
    hours.mockRestore();
});

it("analyzes a manual rota log alike over HTTP and MCP", async () => {
    const input = {
        log: {
            kills: 10,
            entryPerKill: 2,
            drops: [{ name: "Example", pool: "Unique Pool", count: 4, chance: 0.5, unitChaos: 10 }],
        },
        secondsPerKill: 90,
    };
    const url = "https://poe.boats/api/v1/boss-rota/analyze";
    const post = () =>
        api.request(
            url,
            {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
    const call = async () =>
        CallToolResultSchema.parse(
            RpcSchema.parse(
                await (
                    await mcp("tools/call", { name: "analyze_boss_rota_log", arguments: input })
                ).json(),
            ).result,
        );
    const response = await post();
    expect(response.status).toBe(200);
    const report = await response.json();
    expect(report).toMatchObject({
        netChaos: 20,
        netPerHour: 80,
        drops: [{ median: 5, difference: -1 }],
    });
    expect((await call()).structuredContent).toEqual(report);
    input.log.drops[0]!.count = 11;
    expect((await post()).status).toBe(400);
    expect((await call()).isError).toBe(true);
});

it("reads and calculates the Cluster Jewel recipe alike over HTTP and MCP", async () => {
    const leagues = vi
        .spyOn(marketQueries, "getMarketExchangeLeagues")
        .mockResolvedValue(["Covens", "Standard"]);
    const listings = vi.spyOn(craftingRecipeQueries, "findJewelListings").mockResolvedValue({
        listings: new Map([
            [
                "Large Cluster Jewel|Minions deal 10% increased Damage · 12 passives · ilvl 75–83",
                { unitPrice: 50, listingCount: 3, hour: 1_792_836_000 },
            ],
        ]),
        quartiles: new Map(),
    });
    const divine = vi
        .spyOn(marketQueries, "getMarketExchangePrices")
        .mockImplementation(async (_, { itemIds }) => ({
            latestHour: 1_792_836_000,
            prices: new Map(
                itemIds.map((id) => [id, { hour: 1_792_836_000, price: 155, latestPrice: 155 }]),
            ),
        }));
    try {
        const response = await api.request(
            "https://poe.boats/api/v1/arbitrage/cluster-jewels/market?league=Covens&itemLevel=80",
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        const market = await response.json();
        expect(market).toMatchObject({
            league: "Covens",
            itemLevel: 80,
            error: null,
            snapshot: {
                band: { min: 75, max: 83 },
                divine: 155,
                quotes: { "affliction_minion_damage:12": { value: 50, listingCount: 3 } },
            },
        });
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_cluster_recipe_market",
                    arguments: { league: "Covens", itemLevel: 80 },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(market);

        const invalid = await api.request(
            "https://poe.boats/api/v1/arbitrage/cluster-jewels/market?itemLevel=0",
            {},
            { runtime },
        );
        expect(invalid.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_cluster_recipe_market",
                    arguments: { itemLevel: 101 },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(invalidRpc.result).isError).toBe(true);
        expect(listings).toHaveBeenCalledTimes(2);

        const { snapshot } = z.object({ snapshot: ClusterRecipeSnapshotSchema }).parse(market);
        const input = { snapshot, options: { buffer: 5 } };
        const expected = JSON.parse(
            JSON.stringify(calculateClusterRecipe(input.snapshot, input.options)),
        );
        const calculated = await api.request(
            "https://poe.boats/api/v1/arbitrage/cluster-jewels/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(calculated.status).toBe(200);
        expect(await calculated.json()).toEqual(expected);
        const calculatedRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "calculate_cluster_recipe", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(calculatedRpc.result).structuredContent).toEqual(
            expected,
        );

        const refused = { ...input, options: { buffer: 100 } };
        const refusedResponse = await api.request(
            "https://poe.boats/api/v1/arbitrage/cluster-jewels/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(refused),
            },
            { runtime },
        );
        expect(refusedResponse.status).toBe(400);
        const refusedRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "calculate_cluster_recipe", arguments: refused })
            ).json(),
        );
        expect(
            (refusedRpc.result && CallToolResultSchema.parse(refusedRpc.result).isError) ||
                refusedRpc.error,
        ).toBeTruthy();
    } finally {
        leagues.mockRestore();
        listings.mockRestore();
        divine.mockRestore();
    }
});

it("reads and calculates the Forbidden jewel identify value alike over HTTP and MCP", async () => {
    const leagues = vi
        .spyOn(marketQueries, "getMarketExchangeLeagues")
        .mockResolvedValue(["Covens", "Standard"]);
    const unidentified =
        "unid:2DItems/Jewels/PuzzlePieceJewel_CleansingFire|forbidden-jewel-level|ilvl 86-|false|true";
    const listings = vi.spyOn(craftingRecipeQueries, "findJewelListings").mockResolvedValue({
        listings: new Map([
            [unidentified, { unitPrice: 4600, listingCount: 30, hour: 1_792_836_000 }],
            [
                "Forbidden Flame|forbidden-jewel|Deadeye|true|true",
                { unitPrice: 25_000, listingCount: 3, hour: 1_792_836_000 },
            ],
        ]),
        quartiles: new Map([
            [unidentified, { unitPrice: 4750, listingCount: 30, hour: 1_792_836_000 }],
        ]),
    });
    const divine = vi
        .spyOn(marketQueries, "getMarketExchangePrices")
        .mockImplementation(async (_, { itemIds }) => ({
            latestHour: 1_792_836_000,
            prices: new Map(
                itemIds.map((id) => [id, { hour: 1_792_836_000, price: 250, latestPrice: 250 }]),
            ),
        }));
    try {
        const response = await api.request(
            "https://poe.boats/api/v1/arbitrage/forbidden-jewels/market?league=Covens",
            {},
            { runtime },
        );
        expect(response.status).toBe(200);
        const market = await response.json();
        expect(market).toMatchObject({
            league: "Covens",
            error: null,
            snapshot: {
                divine: 250,
                jewels: {
                    "Forbidden Flame": {
                        unidentified: {
                            "ilvl 86-": { value: 4600, listingCount: 30, input: 4750 },
                        },
                        // biome-ignore lint/style/useNamingConvention: Keyed by notable name.
                        identified: { Deadeye: { value: 25_000, listingCount: 3 } },
                    },
                },
            },
        });
        const rpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_forbidden_identify_market",
                    arguments: { league: "Covens" },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(rpc.result).structuredContent).toEqual(market);

        const invalid = await api.request(
            `https://poe.boats/api/v1/arbitrage/forbidden-jewels/market?league=${"x".repeat(101)}`,
            {},
            { runtime },
        );
        expect(invalid.status).toBe(400);
        const invalidRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "get_forbidden_identify_market",
                    arguments: { league: "x".repeat(101) },
                })
            ).json(),
        );
        expect(CallToolResultSchema.parse(invalidRpc.result).isError).toBe(true);
        expect(listings).toHaveBeenCalledTimes(2);

        const { snapshot } = z.object({ snapshot: ForbiddenIdentifySnapshotSchema }).parse(market);
        const input = { snapshot, options: { buffer: 5 } };
        const expected = JSON.parse(
            JSON.stringify(calculateForbiddenIdentify(input.snapshot, input.options)),
        );
        const calculated = await api.request(
            "https://poe.boats/api/v1/arbitrage/forbidden-jewels/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(input),
            },
            { runtime },
        );
        expect(calculated.status).toBe(200);
        expect(await calculated.json()).toEqual(expected);
        const calculatedRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", { name: "calculate_forbidden_identify", arguments: input })
            ).json(),
        );
        expect(CallToolResultSchema.parse(calculatedRpc.result).structuredContent).toEqual(
            expected,
        );

        const refused = { ...input, options: { buffer: 100 } };
        const refusedResponse = await api.request(
            "https://poe.boats/api/v1/arbitrage/forbidden-jewels/calculate",
            {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(refused),
            },
            { runtime },
        );
        expect(refusedResponse.status).toBe(400);
        const refusedRpc = RpcSchema.parse(
            await (
                await mcp("tools/call", {
                    name: "calculate_forbidden_identify",
                    arguments: refused,
                })
            ).json(),
        );
        expect(
            (refusedRpc.result && CallToolResultSchema.parse(refusedRpc.result).isError) ||
                refusedRpc.error,
        ).toBeTruthy();
    } finally {
        leagues.mockRestore();
        listings.mockRestore();
        divine.mockRestore();
    }
});
