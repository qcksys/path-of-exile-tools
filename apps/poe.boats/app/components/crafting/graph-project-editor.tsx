import { itemQuerySchema } from "@poe-tools/item-query";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CurrencyLabel } from "~/components/currency-label";
import { CatalogPicker } from "~/components/recombinator/catalog-item-editor";
import { Button } from "~/components/ui/button";
import { FormSelect, FormSelectItem } from "~/components/ui/form-select";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { ItemGameContext } from "~/context/item-game";
import { graphCalculationKey, useGraphPreview } from "~/hooks/use-graph-preview";
import { discoverCraftingCosts, discoverGraphCraftingCosts } from "~/lib/crafting-cost-inputs";
import { CraftingEngine } from "~/lib/crafting-engine";
import { liveExchangePrices } from "~/lib/crafting-exchange";
import { projectFromItem } from "~/lib/crafting-graph-authoring";
import { livePurchasePrices } from "~/lib/crafting-market";
import { craftingNodeCostKey } from "~/lib/crafting-node-prices";
import {
    availableCorrection,
    rulesetAllowsScopedCraftPrices,
    rulesetAllowsSimpleCraft,
} from "~/lib/crafting-rulesets";
import { liveSourcePrices } from "~/lib/crafting-sources";
import { craftingItemOptions } from "~/lib/item-presentation";
import type { CraftingCatalog } from "~/schemas/crafting";
import { type CraftingGraph, craftingGraphSchema } from "~/schemas/crafting-graph";
import {
    type CraftingGraphResult,
    craftingGraphResultSchema,
} from "~/schemas/crafting-graph-result";
import { craftingMarketRefreshResultSchema } from "~/schemas/crafting-market";
import type { CraftingRuleset, CraftingRulesetIndex } from "~/schemas/crafting-rulesets";
import type { CraftingDraft } from "~/schemas/crafting-workspace";
import { ExchangePricePicker } from "./exchange-price-picker";
import { GraphBuyIn } from "./graph-buy-in";
import { GraphCanvas } from "./graph-canvas";
import { GraphNodeEditor, GraphPriceInput } from "./graph-node-editor";
import { GraphOutcomeEditor } from "./graph-outcome-editor";
import { graphControl } from "./graph-query-editor";
import { GraphSamples } from "./graph-samples";
import { ProcessCostHistory } from "./process-cost-history";
import { SourcePricePicker } from "./source-price-picker";

export function GraphProjectEditor({
    project,
    currentCatalog,
    ruleset,
    index,
    onChange,
    onCopy,
    onExport,
}: {
    project: CraftingDraft;
    currentCatalog?: CraftingCatalog;
    ruleset: CraftingRuleset;
    index: CraftingRulesetIndex;
    onChange: (graph: CraftingGraph) => void;
    onCopy: () => void;
    onExport: () => void;
}) {
    const graph = project.graph;
    const [catalog, setCatalog] = useState<CraftingCatalog>();
    const [selected, setSelected] = useState(graph.entry);
    const [fullWidth, setFullWidth] = useState(true);
    const [addingInput, setAddingInput] = useState(false);
    const [adopting, setAdopting] = useState<CraftingRuleset>();
    const adoption = useRef<AbortController | null>(null);
    useEffect(() => () => adoption.current?.abort(), []);
    const [error, setError] = useState("");
    const [busy, setBusy] = useState(false);
    const [refreshTick, setRefreshTick] = useState(0);
    const [marketStatus, setMarketStatus] = useState({
        revision: 0,
        pending: false,
        issues: [] as string[],
    });
    const change = useRef(onChange);
    change.current = onChange;
    const hasMarketPrices =
        livePurchasePrices(graph).length +
            liveExchangePrices(graph).length +
            liveSourcePrices(graph).length >
        0;
    const [calculation, setCalculation] = useState<{
        revision: number;
        key: string;
        result: CraftingGraphResult;
    }>();
    const calculationKey = graphCalculationKey(graph);
    const currentCalculationKey = useRef(calculationKey);
    currentCalculationKey.current = calculationKey;
    const worker = useRef<Worker | null>(null);
    const revision = useRef(project.revision);
    revision.current = project.revision;
    const engine = useMemo(() => (catalog ? new CraftingEngine(catalog) : undefined), [catalog]);
    useEffect(() => {
        if (!hasMarketPrices) return;
        const refresh = () => setRefreshTick((tick) => tick + 1);
        const timer = window.setInterval(refresh, 60_000);
        window.addEventListener("focus", refresh);
        return () => {
            window.clearInterval(timer);
            window.removeEventListener("focus", refresh);
        };
    }, [hasMarketPrices]);
    // biome-ignore lint/correctness/useExhaustiveDependencies: The refresh counter triggers the same request on focus, timer and explicit retry.
    useEffect(() => {
        const started = project.revision;
        if (!hasMarketPrices) {
            setMarketStatus({ revision: started, pending: false, issues: [] });
            return;
        }
        if (!engine) return;
        const controller = new AbortController();
        setMarketStatus({ revision: started, pending: true, issues: [] });
        void (async () => {
            try {
                const response = await fetch("/api/v1/crafting/market/refresh", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ graph }),
                    signal: controller.signal,
                });
                if (!response.ok)
                    throw new Error(
                        "Live market prices could not be refreshed. Retry or enter a manual price before calculating.",
                    );
                const result = craftingMarketRefreshResultSchema.parse(await response.json());
                if (controller.signal.aborted || revision.current !== started) return;
                setMarketStatus({ revision: started, pending: false, issues: result.issues });
                if (
                    JSON.stringify(result.graph) !==
                    JSON.stringify(craftingGraphSchema.parse(graph))
                )
                    change.current(result.graph);
            } catch (error) {
                if (!controller.signal.aborted && revision.current === started)
                    setMarketStatus({
                        revision: started,
                        pending: false,
                        issues: [error instanceof Error ? error.message : "Market refresh failed."],
                    });
            }
        })();
        return () => controller.abort();
    }, [engine, graph, hasMarketPrices, project.revision, refreshTick]);
    const fail = useCallback(
        (error: unknown) => setError(error instanceof Error ? error.message : String(error)),
        [],
    );
    const update = (next: CraftingGraph) => {
        try {
            onChange(next);
            setError("");
        } catch (error) {
            fail(error);
        }
    };
    const latest = availableCorrection(index, graph);
    // biome-ignore lint/correctness/useExhaustiveDependencies: Catalog identity comes from the pinned ruleset, not editable graph fields.
    useEffect(() => {
        if (
            currentCatalog &&
            ruleset.craftingSha256 === currentCatalog.craftingSha256 &&
            ruleset.manifestSha256 === currentCatalog.manifestSha256
        ) {
            setCatalog(currentCatalog);
            return;
        }
        setCatalog(undefined);
        const loader = new Worker("/game-data/history/worker.mjs", { type: "module" });
        loader.onmessage = ({ data }) => {
            if (data.type === "catalog") setCatalog(data.catalog);
            if (data.type === "error") fail(data.error);
        };
        loader.onerror = (event) => fail(event.message);
        loader.postMessage({ type: "catalog", graph });
        return () => loader.terminate();
    }, [ruleset, currentCatalog, fail]);
    useEffect(() => {
        worker.current?.terminate();
        worker.current = null;
        setBusy(false);
        return () => worker.current?.terminate();
    }, [calculationKey]);
    const result = calculation?.result;
    const stale = calculation && calculation.key !== calculationKey;
    const preview = useGraphPreview(graph, Boolean(engine) && !busy && (!result || Boolean(stale)));
    const select = useCallback((id: string) => setSelected(id), []);
    const costs = useMemo(() => {
        if (!engine) return [];
        const observed = [result, preview.result]
            .flatMap((entry) => [
                ...(entry?.missingPrices ?? []),
                ...Object.keys(entry?.spending ?? {}),
            ])
            .filter(
                (id) =>
                    !id.startsWith("purchase:") &&
                    !id.startsWith("sale:") &&
                    !id.startsWith("node:"),
            );
        return discoverGraphCraftingCosts(engine, graph, observed).map(
            ({ id, name }): [string, string] => [id, name],
        );
    }, [engine, graph, result, preview.result]);
    const nodeCosts = useMemo(() => {
        if (!engine || !rulesetAllowsScopedCraftPrices(graph.ruleset)) return [];
        return graph.nodes.flatMap((node) =>
            node.kind === "craft"
                ? discoverCraftingCosts(engine, [node.method])
                      .filter(
                          (cost) =>
                              cost.id.startsWith("generated:") || cost.id === "service:recombine",
                      )
                      .map((cost) => ({
                          id: craftingNodeCostKey(node.id, cost.id),
                          costId: cost.id,
                          label: `${node.name} · ${cost.name}`,
                      }))
                : [],
        );
    }, [engine, graph.nodes, graph.ruleset]);
    function run() {
        worker.current?.terminate();
        const next = new Worker("/game-data/history/worker.mjs", { type: "module" });
        worker.current = next;
        setBusy(true);
        setError("");
        const started = project.revision;
        const startedKey = calculationKey;
        next.onmessage = ({ data }) => {
            if (currentCalculationKey.current !== startedKey) return;
            if (data.type === "error") {
                fail(data.error);
                setBusy(false);
            } else if (data.result) {
                const parsed = craftingGraphResultSchema.safeParse(data.result);
                if (parsed.success)
                    setCalculation({ revision: started, key: startedKey, result: parsed.data });
                else fail("The calculation returned an invalid result.");
                if (data.type === "done" || !parsed.success) {
                    setBusy(false);
                    next.terminate();
                }
            }
        };
        next.onerror = (event) => {
            fail(event.message);
            setBusy(false);
        };
        next.postMessage({ type: "calculate", graph });
    }
    function addCraft() {
        if (!engine) return;
        const method = engine.catalog.crafting.currencies.find(
            (entry) => entry.action === "transmute_to_magic",
        )!;
        const id = crypto.randomUUID();
        update({
            ...graph,
            entry: id,
            nodes: [
                ...graph.nodes,
                {
                    id,
                    kind: "craft",
                    name: "Craft item",
                    output: itemQuerySchema.parse({ game: graph.game }),
                    inputs: [{ id: "item", name: "Item 1", source: graph.entry }],
                    method: { kind: "currency", id: method.id },
                    branches: [],
                    ...(rulesetAllowsSimpleCraft(graph.ruleset)
                        ? { smart: { kind: "once" as const }, ordering: "manual" as const }
                        : { ordering: "automatic" as const }),
                    fallback: { kind: "return" },
                },
            ],
        });
        setSelected(id);
    }
    async function adopt(target: CraftingRuleset) {
        if (adoption.current) return;
        const controller = new AbortController();
        adoption.current = controller;
        const started = project.revision;
        setAdopting(target);
        setError("");
        try {
            const response = await fetch("/api/v1/crafting/rulesets/adopt", {
                method: "POST",
                signal: controller.signal,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ graph, era: target.era, revision: target.revision }),
            });
            const data = await response.json();
            if (!response.ok)
                throw new Error(
                    data && typeof data === "object" && "error" in data
                        ? String(data.error)
                        : "This revision could not be applied.",
                );
            if (!data || typeof data !== "object" || !("graph" in data))
                throw new Error("The revision returned no project.");
            if (controller.signal.aborted) return;
            if (revision.current !== started)
                throw new Error("The project changed. Apply the version again.");
            update(craftingGraphSchema.parse(data.graph));
        } catch (error) {
            if (!controller.signal.aborted) fail(error);
        } finally {
            adoption.current = null;
            if (!controller.signal.aborted) setAdopting(undefined);
        }
    }
    const editor = (
        <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
                <Label className="block min-w-64 flex-1 text-xs text-muted-foreground">
                    Project name
                    <Input
                        key={graph.name}
                        className={`${graphControl} mt-1 text-xl font-semibold text-foreground`}
                        defaultValue={graph.name}
                        onBlur={(event) => {
                            if (event.target.value.trim() && event.target.value !== graph.name)
                                update({ ...graph, name: event.target.value });
                        }}
                    />
                </Label>
                <div className="flex flex-wrap gap-2">
                    <Button variant="outline" onClick={onCopy}>
                        Duplicate project
                    </Button>
                    <Button variant="outline" onClick={onExport}>
                        Export project
                    </Button>
                    <Button
                        onClick={run}
                        disabled={
                            busy ||
                            (hasMarketPrices &&
                                (marketStatus.revision !== project.revision ||
                                    marketStatus.pending ||
                                    marketStatus.issues.length > 0))
                        }
                    >
                        {busy ? "Calculating…" : "Calculate process"}
                    </Button>
                    {busy && (
                        <Button
                            variant="outline"
                            onClick={() => {
                                worker.current?.terminate();
                                setBusy(false);
                            }}
                        >
                            Stop
                        </Button>
                    )}
                </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span role="status">
                    {(adopting ?? ruleset).label} · {(adopting ?? ruleset).revision} ·{" "}
                    {adopting ? "Validating…" : `draft revision ${project.revision}`}
                </span>
                {latest && (
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={Boolean(adopting)}
                        onClick={() => void adopt(latest)}
                    >
                        Correction available · adopt {latest.revision}
                    </Button>
                )}
            </div>
            <GraphBuyIn graph={graph} catalog={catalog} onChange={update} />
            <ProcessCostHistory graph={graph} />
            <details className="text-xs text-muted-foreground">
                <summary className="cursor-pointer">Crafting version</summary>
                <form
                    key={`${ruleset.era}:${ruleset.revision}:${Boolean(adopting)}`}
                    className="mt-2 flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        const selected = new FormData(event.currentTarget).get("revision");
                        const target = index.revisions.find(
                            (entry) =>
                                entry.game === graph.game &&
                                `${entry.era}:${entry.revision}` === selected,
                        );
                        if (target) void adopt(target);
                    }}
                >
                    <Label>
                        Retained era and revision
                        <FormSelect
                            name="revision"
                            className={graphControl}
                            disabled={Boolean(adopting)}
                            defaultValue={`${(adopting ?? ruleset).era}:${(adopting ?? ruleset).revision}`}
                        >
                            {index.revisions
                                .filter((entry) => entry.game === graph.game)
                                .map((entry) => (
                                    <FormSelectItem
                                        key={`${entry.era}:${entry.revision}`}
                                        value={`${entry.era}:${entry.revision}`}
                                    >
                                        {entry.label} · {entry.revision}
                                    </FormSelectItem>
                                ))}
                        </FormSelect>
                    </Label>
                    <Button type="submit" variant="outline" size="sm" disabled={Boolean(adopting)}>
                        Apply selected version
                    </Button>
                    <p className="w-full">
                        Opening this project preserves its saved rules. Changing version validates
                        the process and requires a new calculation.
                    </p>
                </form>
            </details>
            {error && (
                <p
                    role="alert"
                    className="rounded border border-destructive/40 bg-destructive/5 p-3 text-sm"
                >
                    {error}
                </p>
            )}
            {hasMarketPrices && (
                <section
                    className="rounded border border-border p-3 text-xs"
                    aria-label="Live market prices"
                >
                    <p>
                        {marketStatus.pending
                            ? "Refreshing market prices…"
                            : marketStatus.issues.length
                              ? "Market prices need attention."
                              : "Market prices refreshed. Refreshes every minute and when returning to this window."}
                    </p>
                    {marketStatus.issues.map((issue) => (
                        <p key={issue} role="alert">
                            {issue}
                        </p>
                    ))}
                    <Button
                        size="sm"
                        variant="outline"
                        disabled={marketStatus.pending}
                        onClick={() => setRefreshTick((tick) => tick + 1)}
                    >
                        Refresh market prices
                    </Button>
                </section>
            )}
            <section className="grid gap-3 sm:grid-cols-3" aria-label="Process estimate">
                {(
                    [
                        [
                            "Expected cost",
                            result?.meanCost === null || !result ? (
                                "Unresolved"
                            ) : (
                                <>
                                    {result.meanCost.toFixed(2)}{" "}
                                    <CurrencyLabel currency={graph.currency} game={graph.game} />
                                </>
                            ),
                        ],
                        [
                            "Target probability after retries",
                            result?.probability === null || !result
                                ? "Not calculated"
                                : `${(result.probability * 100).toFixed(1)}%`,
                        ],
                        [
                            "Net after explicit sales",
                            result?.meanProfit === null || !result ? (
                                "Unresolved"
                            ) : (
                                <>
                                    {result.meanProfit.toFixed(2)}{" "}
                                    <CurrencyLabel currency={graph.currency} game={graph.game} />
                                </>
                            ),
                        ],
                    ] satisfies [string, ReactNode][]
                ).map(([label, value]) => (
                    <div key={label} className="rounded border border-border bg-card px-4 py-3">
                        <p className="text-xs text-muted-foreground">{label}</p>
                        <p className="mt-1 font-mono text-xl">{value}</p>
                    </div>
                ))}
            </section>
            {stale && (
                <p role="status" className="text-sm text-amber-600">
                    The project changed. Recalculate to update these estimates.
                </p>
            )}
            {result && (
                <div className="text-xs text-muted-foreground">
                    <p>
                        {result.trials.toLocaleString()} sampled trials ·{" "}
                        {result.meanActions?.toFixed(1) ?? "?"} expected actions ·{" "}
                        {result.complete ? "Completed estimate" : "Incomplete estimate"}
                    </p>
                    {result.missingPrices.length > 0 && (
                        <p>
                            Missing prices:{" "}
                            {result.missingPrices
                                .map((id) => {
                                    try {
                                        return engine?.costName(id) ?? id;
                                    } catch {
                                        return id;
                                    }
                                })
                                .join(", ")}
                        </p>
                    )}
                    {Object.entries(result.errors).map(([message, count]) => (
                        <p key={message} role="alert">
                            {message} ({count} trials)
                        </p>
                    ))}
                    {result.excludedRecovery > 0 && (
                        <p>
                            {result.excludedRecovery} discarded or unpriced recoveries; these are
                            not verified zero-value items.
                        </p>
                    )}
                </div>
            )}
            {engine && result && !stale && !busy && (
                <GraphSamples
                    key={calculation?.revision}
                    engine={engine}
                    graph={graph}
                    result={result}
                    ruleset={ruleset}
                />
            )}
            {engine ? (
                <GraphCanvas
                    engine={engine}
                    fullWidth={fullWidth}
                    onFullWidthChange={setFullWidth}
                    graph={graph}
                    selected={selected}
                    onSelect={select}
                    onChange={update}
                    result={stale ? preview.result : (result ?? preview.result)}
                    previewStatus={
                        result && !stale
                            ? `Process sample: ${result.trials} trials${result.complete ? "" : " · incomplete"}.`
                            : preview.error
                              ? `Preview unavailable: ${preview.error}`
                              : preview.busy
                                ? "Generating item previews and outcome odds…"
                                : `Initial sample: ${preview.result?.trials ?? 0} trials${preview.result && !preview.result.complete ? " · incomplete; some paths were not reached" : ""}. Calculate process for a larger estimate.`
                    }
                    onError={fail}
                    renderStepEditor={(node, section) => (
                        <GraphNodeEditor
                            graph={graph}
                            node={node}
                            engine={engine}
                            ruleset={ruleset}
                            onChange={update}
                            onError={fail}
                            result={stale ? undefined : result}
                            initialSection={section}
                        />
                    )}
                    renderOutcomeEditor={(outcome) => (
                        <GraphOutcomeEditor
                            graph={graph}
                            catalog={engine.catalog}
                            outcomeId={outcome.id}
                            onChange={update}
                            onError={fail}
                        />
                    )}
                    toolbar={
                        <>
                            <Button variant="outline" size="sm" onClick={addCraft}>
                                Add craft step
                            </Button>
                            <Button
                                variant="outline"
                                size="sm"
                                aria-expanded={addingInput}
                                onClick={() => setAddingInput(!addingInput)}
                            >
                                Add item input
                            </Button>
                            {addingInput && (
                                <div className="w-80 rounded border bg-card p-3">
                                    <CatalogPicker
                                        id="additional-input-base"
                                        label="New input base"
                                        options={craftingItemOptions(engine.catalog)}
                                        onSelect={(baseId) => {
                                            try {
                                                const input = projectFromItem(
                                                    ruleset,
                                                    engine.createItem(baseId, 86),
                                                    "Additional input",
                                                ).nodes[0]!;
                                                const id = crypto.randomUUID();
                                                update({
                                                    ...graph,
                                                    nodes: [
                                                        ...graph.nodes,
                                                        {
                                                            ...input,
                                                            id,
                                                            name: "Additional input",
                                                            position: undefined,
                                                        },
                                                    ],
                                                });
                                                setSelected(id);
                                                setAddingInput(false);
                                            } catch (error) {
                                                fail(error);
                                            }
                                        }}
                                    />
                                </div>
                            )}
                        </>
                    }
                    settings={
                        <details className="rounded-lg border border-border p-4" open>
                            <summary className="cursor-pointer text-sm font-semibold">
                                Prices & calculation
                            </summary>
                            <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                <Label className="block text-xs">
                                    Sampled trials
                                    <Input
                                        className={graphControl}
                                        type="number"
                                        min="1"
                                        max="100000"
                                        value={graph.iterations}
                                        onChange={(event) =>
                                            update({
                                                ...graph,
                                                iterations: Number(event.target.value),
                                            })
                                        }
                                    />
                                </Label>
                                <Label className="block text-xs">
                                    Maximum steps per trial
                                    <Input
                                        className={graphControl}
                                        type="number"
                                        min="1"
                                        max="1000000"
                                        value={graph.maxSteps}
                                        onChange={(event) =>
                                            update({
                                                ...graph,
                                                maxSteps: Number(event.target.value),
                                            })
                                        }
                                    />
                                </Label>
                                {costs.map(([id, name]) => (
                                    <GraphPriceInput
                                        key={id}
                                        label={name}
                                        itemId={id}
                                        game={graph.game}
                                        currency={graph.currency}
                                        value={graph.prices[id] ?? null}
                                        onChange={(price) => {
                                            const prices = { ...graph.prices };
                                            if (price) prices[id] = price;
                                            else delete prices[id];
                                            update({ ...graph, prices });
                                        }}
                                    />
                                ))}
                            </div>
                            {nodeCosts.length > 0 && (
                                <section
                                    className="mt-4 space-y-3"
                                    aria-label="Prices for individual steps"
                                >
                                    <p className="text-sm font-medium">
                                        Prices for individual steps
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        Enter a manual assumption for each step. Blank fields use
                                        the shared prices above.
                                    </p>
                                    <div className="grid gap-3 md:grid-cols-2">
                                        {nodeCosts.map(({ id, costId, label }) => (
                                            <GraphPriceInput
                                                key={id}
                                                label={label}
                                                currency={graph.currency}
                                                game={graph.game}
                                                value={graph.prices[id] ?? null}
                                                fallback={graph.prices[costId] ?? null}
                                                onChange={(price) => {
                                                    const prices = { ...graph.prices };
                                                    if (price) prices[id] = price;
                                                    else delete prices[id];
                                                    update({ ...graph, prices });
                                                }}
                                            />
                                        ))}
                                    </div>
                                </section>
                            )}
                            <ExchangePricePicker graph={graph} entries={costs} onChange={update} />
                            <SourcePricePicker
                                graph={graph}
                                engine={engine}
                                entries={costs}
                                onChange={update}
                            />
                        </details>
                    }
                />
            ) : (
                <p role="status">Loading this revision's item catalog…</p>
            )}
        </div>
    );
    return <ItemGameContext.Provider value={graph.game}>{editor}</ItemGameContext.Provider>;
}
