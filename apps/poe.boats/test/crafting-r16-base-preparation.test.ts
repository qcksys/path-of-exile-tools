import { createHash } from "node:crypto";
import { expect, it } from "vite-plus/test";
import { discoverGraphCraftingCosts } from "../app/lib/crafting-cost-inputs";
import { seededRandom } from "../app/lib/crafting-engine";
import { craftingPresets, projectFromPreset } from "../app/lib/crafting-presets";
import { rulesetReference, validateRulesetGraph } from "../app/lib/crafting-rulesets";
import { currency, engine } from "./crafting-fixtures";
import { quote, runGraphTrial } from "./crafting-graph-fixtures";
import { historyIndex, retainedEngine, retainedRevision } from "./crafting-history-fixtures";

const prior = historyIndex.revisions.find(
    (entry) => entry.game === "poe1" && entry.revision === "r15",
)!;
const ruleset = historyIndex.revisions.find(
    (entry) => entry.game === "poe1" && entry.revision === "r20",
)!;
const sourceId = "shield-make-heat-influence-base";
const targetIds = ["block-make-base", "max-res-make-base"] as const;
const transmute = currency("transmute_to_magic").id;
const regal = currency("upgrade_magic_to_rare").id;
const shaper = "Metadata/Items/Currency/CurrencyAddModToRareShaper";
const scour = currency("convert_to_normal").id;
const partitions = [
    { id: "buy-scour", crafted: false, enchanted: false },
    { id: "buy-scour-crafted", crafted: true, enchanted: false },
    { id: "buy-scour-enchanted", crafted: false, enchanted: true },
    { id: "buy-scour-crafted-enchanted", crafted: true, enchanted: true },
] as const;
const historicalHashes = {
    r1: "2b1763ef104165b82522e0792b6963ceedd45e7f7ab91161f475c2aa9ef493ac",
    r2: "25312b238f1e6f924112a43bb9c7ed4059b40e12a092c49f963f55c5088982e7",
    r3: "72c22e38d1387c28fe784e1863e9a8f0097b1a228a14266ccfeec7a650b7352e",
    r4: "0326156a84f8712aad7998e92d54e07878c74c6a9a24a904bfbb48459ccab84e",
    r5: "1f3e58c0930fd3e70f60c30a4459e84c214ee9df3f748ce283abe28199e2533b",
    r6: "92ff09f5115d7dc77514bd673241039704b355a3cb99148305aa15a109d98bac",
    r7: "4a1c63155475e6c74872062687b3bb2a67a3567f7bcbd453e7230e4c38712413",
    r8: "7472355f1b7a67b3baee8a8120be841525b1020b2d7df851b73dc0fdd01e1be8",
    r9: "72a830280d49dcaf10ada1f6d34ae5878cbc287c43b7c8e9bc090f4826836b73",
    r10: "3a858e07e1bf3b6a29a0ea1c5ecc9fe855dc3c828d8836682036a99bcafee027",
    r11: "d571c0732be8a6b96f5443e1844d5dcf524afa967fcf042a33b99f6ce513d171",
    r12: "2adec1c4d54800309568892990fbe7fcd03ccdcaec5a878a447113e1d1c3a993",
    r13: "1ac87e0daf60d6765bd39ec242ef90bec5d916dc47962ca1ab86d06bd7510844",
    r14: "5902b4f55c12fcba3dc6d4f39ea67c88b34dd81a7ec7a7e1663f1f53f93e222b",
    r15: "6cdad20c2a6180d200cddc2a487e5888418af5d83ef7656c4b0ee425578c90db",
};
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Each revision is projected with the catalog it was published with, so the hashes check current
// preset code rather than the current build's data.
it.each(Object.entries(historicalHashes))(
    "preserves every active %s preset projection",
    async (revision, expected) => {
        const retained = historyIndex.revisions.find(
            (entry) => entry.game === "poe1" && entry.revision === revision,
        )!;
        const published = await retainedEngine(retained);
        const projections = craftingPresets.map(({ id: presetId }) => {
            try {
                const graph = projectFromPreset(published, retained, presetId);
                return { revision, presetId, sha256: hash({ ...graph, id: "" }) };
            } catch (error) {
                return {
                    revision,
                    presetId,
                    error: error instanceof Error ? error.message : String(error),
                };
            }
        });
        expect(hash(projections)).toBe(expected);
    },
);

it.each(craftingPresets)("changes only the Heat-attuned source in $id", ({ id }) => {
    const before = projectFromPreset(engine, prior, id);
    const graph = projectFromPreset(engine, ruleset, id);
    if (id === "life-block-shield") {
        expect(
            graph.nodes.filter((node) => node.id.startsWith("shield-make-heat-influence-")),
        ).toHaveLength(5);
        graph.nodes = graph.nodes.filter(
            (node) => !node.id.startsWith("shield-make-heat-influence-"),
        );
        for (const node of graph.nodes)
            if (node.kind === "acquire" && targetIds.some((target) => target === node.id))
                node.alternatives = node.alternatives.filter(
                    (alternative) => alternative.id !== "make-shaper",
                );
    }
    expect({ ...graph, id: before.id, ruleset: before.ruleset }).toEqual(before);
});

function heatFixture(targetId: string, alternativeId = "buy") {
    const graph = projectFromPreset(engine, ruleset, "life-block-shield");
    const source = graph.nodes.find((node) => node.id === sourceId);
    const target = graph.nodes.find((node) => node.id === targetId);
    if (source?.kind !== "acquire" || target?.kind !== "acquire")
        throw new Error("Missing Heat-attuned influence route.");
    const purchase = source.alternatives.find((alternative) => alternative.id === alternativeId);
    if (purchase?.kind !== "purchase" || target.alternatives[0]?.kind !== "purchase")
        throw new Error("Missing Heat-attuned source purchase.");
    source.choice = { mode: "pinned", alternativeId };
    target.choice = { mode: "pinned", alternativeId: "make-shaper" };
    purchase.price = quote(10);
    graph.entry = target.id;
    graph.outcomes[0]!.query = target.output;
    graph.prices = {
        [transmute]: quote(1),
        [regal]: quote(2),
        [shaper]: quote(3),
        [scour]: quote(4),
    };
    return { graph, source, target, purchase, checkpoint: target.alternatives[0].item };
}

it.each(targetIds)("constructs the exact %s checkpoint from one clean source", (targetId) => {
    const { graph, source, purchase, checkpoint } = heatFixture(targetId);
    expect(purchase.item).toEqual({ ...checkpoint, influences: [] });
    expect(purchase.sourcePreparation).toEqual({ kind: "influence-ready-v1" });
    expect(source.alternatives).toHaveLength(5);
    expect(checkpoint.implicits).toEqual([
        {
            id: "ChanceToInflictScorchOnEnemyOnBlockImplicitE1",
            values: [100],
            crafted: false,
            fractured: false,
        },
    ]);
    const result = runGraphTrial(graph, seededRandom(42));
    expect(result).toMatchObject({
        success: true,
        purchases: 1,
        actions: 4,
        cost: 20,
        missingPrices: [],
    });
    expect(result.item).toEqual(checkpoint);
    expect(result.spending).toMatchObject({ [transmute]: 1, [regal]: 1, [shaper]: 1, [scour]: 1 });
    expect(discoverGraphCraftingCosts(engine, graph).map((cost) => cost.id)).toContain(shaper);
});

it.each(
    targetIds.flatMap((targetId) => partitions.map((partition) => ({ targetId, ...partition }))),
)(
    "pays every $id cleanup before constructing $targetId",
    ({ targetId, id, crafted, enchanted }) => {
        const { graph, purchase, checkpoint } = heatFixture(targetId, id);
        expect(purchase.sourcePreparation).toEqual({ kind: "scour-v1", crafted, enchanted });
        const scours = 2 + Number(crafted) + 3 * Number(enchanted);
        const result = runGraphTrial(graph, seededRandom(42));
        expect(result).toMatchObject({
            success: true,
            purchases: 1,
            actions: 5 + Number(crafted) + Number(enchanted),
            cost: 16 + 4 * scours,
            missingPrices: [],
        });
        expect(result.item).toEqual(checkpoint);
        expect(result.spending[scour]).toBe(scours);
    },
);

it.each([shaper, scour])("keeps the Heat-attuned route cost unknown without %s", (missing) => {
    const { graph } = heatFixture(targetIds[0], "buy-scour-crafted-enchanted");
    delete graph.prices[missing];
    expect(runGraphTrial(graph, seededRandom(42))).toMatchObject({
        success: true,
        cost: null,
        missingPrices: [missing],
    });
});

it("refuses the Heat-attuned source in the retained r15 engine", async () => {
    const retained = await retainedRevision(prior);
    const { graph } = heatFixture(targetIds[0]);
    graph.ruleset = rulesetReference(prior);
    expect(() => validateRulesetGraph(prior, graph)).toThrow(/16/);
    expect(() => retained.runtime.createSimulation(retained.catalog, graph)).toThrow();
});
