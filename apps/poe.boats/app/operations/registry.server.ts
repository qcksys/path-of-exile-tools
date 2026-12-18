import { z } from "zod";
import {
    getMarketData,
    getMarketExchangeItem,
    getPoe2MarketExchange,
    getWatchListMarkets,
} from "~/db/queries/market.queries";
import { sStashUniqueHourlyS } from "~/db/schema/stash.unique-hourly";
import { analyzeRotaLog, analyzeRotaSchema, rotaAnalysisSchema } from "~/lib/boss-rota-log";
import {
    collectorFilters,
    collectorResult,
    loadCollectorGallery,
} from "~/lib/collector-items.server";
import { exchangeRouteOptions, exchangeRouteResult } from "~/lib/exchange-routes";
import { orbRatesSchema } from "~/lib/poe2-orb-rates";
import { beastFilters, listTamedBeasts, tamedBeastsSchema } from "~/lib/tamed-beasts";
import { getExchangeRankingChart, getExchangeRankings } from "~/operations/exchange-ranking.server";
import {
    ArbitrageGameSchema,
    ClusterRecipeItemLevelSchema,
    ClusterRecipeSnapshotSchema,
    ForbiddenIdentifySnapshotSchema,
    MarketSnapshotSchema,
    VendorRecipeSchema,
} from "~/schemas/arbitrage";
import { bossRotaInputSchema, bossRotaResultSchema } from "~/schemas/boss-rota";
import {
    rankingChartInput,
    rankingChartResult,
    rankingInput,
    rankingResult,
} from "~/schemas/exchange-ranking";
import {
    marketCategorySchema,
    marketExchangeItemInputSchema,
    marketExchangeListRowSchema,
    marketExchangeRowSchema,
    marketExchangeUnitSchema,
    marketFiltersSchema,
    marketPriceTrendSchema,
    mergedMarketPriceSchema,
    poe2MarketFiltersSchema,
} from "~/schemas/market";
import { recombinatorCatalogSchema } from "~/schemas/recombinator-catalog";
import { ScarabPricesDataSchema } from "~/schemas/scarab";
import { SharedSetSchema } from "~/schemas/share";
import { watchListPricesInputSchema, watchPairRateSchema } from "~/schemas/watch-lists";
import { loadArbitrageMarket, loadExchangeRoutes } from "~/services/arbitrage.server";
import { loadBossRota } from "~/services/boss-rota.server";
import { loadClusterRecipeMarket } from "~/services/cluster-recipe.server";
import { loadForbiddenIdentifyMarket } from "~/services/forbidden-identify.server";
import { bossRotaAlertOperations } from "./boss-rota-alerts";
import { bossRotaLogOperations } from "./boss-rota-logs";
import { calculatorOperations } from "./calculators";
import { craftingBuyInOperations } from "./crafting-buy-in";
import { craftingCloudOperations } from "./crafting-cloud";
import { craftingGraphOperations } from "./crafting-graph";
import { craftingItemQueryOperations } from "./crafting-item-queries";
import { craftingMarketOperations } from "./crafting-market";
import { craftingMethodProjectOperations } from "./crafting-method-project";
import { craftingPresetOperations } from "./crafting-presets";
import { craftingRulesetOperations } from "./crafting-rulesets";
import { craftingTradeOperations } from "./crafting-trade";
import { craftingWorkbenchOperations } from "./crafting-workbench";
import { craftingWorkspaceOperations } from "./crafting-workspace";
import { idolPlannerOperations } from "./idol-planner";
import { defineOperation, EmptySchema, OkSchema } from "./operation";
import { PlannerCommandSchema } from "./planner";
import {
    CreateSetSchema,
    CreateShareSchema,
    GetShareSchema,
    LeaguePriceSchema,
    SavedSetSchema,
    SetIdSchema,
    UpdateSetSchema,
} from "./planner-contracts";
import { preferenceOperations } from "./preferences";
import { recombinatorCraftingOperations } from "./recombinator-crafting";
import {
    createSavedSet,
    deleteSavedSet,
    editSavedSet,
    getSavedSet,
    listSavedSets,
    updateSavedSet,
} from "./saved-planner.server";
import { serverStatusOperation } from "./server-status";
import { createPlannerShare, getPlannerShare, getScarabPrices } from "./shares.server";
import { watchListOperations } from "./watch-lists";

const saved = {
    family: "sets",
    ui: "/integrations",
    access: "account",
    readOnly: false,
    method: "post",
} as const;
const shared = {
    family: "idol-planner",
    ui: "/1/idol-planner",
    access: "public",
    readOnly: true,
    method: "get",
} as const;
// List rows and history merge or filter link counts, and show merchant tabs only, so a market row
// has neither. Its locked prices only order and filter the list.
const marketRow = sStashUniqueHourlyS
    .omit({
        links: true,
        tab: true,
        priceChaos: true,
        priceDivine: true,
        allTabsPriceChaos: true,
        allTabsPriceDivine: true,
    })
    .extend({
        soldAgeSeconds: z
            .number()
            .nonnegative()
            .nullable()
            .describe(
                "Mean age in seconds at likely sale, weighted across the selected link groups",
            ),
    });
const marketListRow = marketRow.extend({
    category: marketCategorySchema,
    rank: z.coerce.number(),
    periodSales: z.number(),
    periodRemovals: z.number(),
    periodPending: z.number(),
    baseDescription: z
        .string()
        .nullable()
        .describe("A crafting base's item class, attributes and level requirement; null otherwise"),
    recentSales: z.object({
        hourly: z
            .array(z.number())
            .describe("Likely sales in each of the 24 hours to the season's latest, oldest first"),
        daily: z
            .array(z.number())
            .describe(
                "Likely sales on each of the 7 UTC days to the season's latest hour, oldest first",
            ),
    }),
    priceTrend: marketPriceTrendSchema.describe(
        "Prices in `currency`, each the market's spike-protected lowest ask locked on the market hour when it was written (in chaos or divine, or chaos converted at that hour's rate for another currency), as the price cell and the price order read it: of every listing currency's asks merged at the hour's rates, the first of the lowest ask, 10th percentile and lower quartile that is at least half the median, else the median. Every price and change is null in the `forbidden` category",
    ),
});
const priceRates = (when: string) =>
    z
        .record(z.string(), z.number())
        .describe(
            `Units of each of the game's price currencies (PoE 1 chaos and divine; PoE 2 exalted, chaos, annul and divine) per exchange unit ${when}, for the value display; currencies without an exchange rate are absent`,
        );
const historyUnit = z
    .string()
    .describe("The currency `history` prices are in: chaos for PoE 1 realms, exalted for poe2");
const season = z.object({
    league: z.string(),
    firstHour: z.union([z.string(), z.number()]).nullable(),
    latestHour: z.union([z.string(), z.number()]).nullable(),
});
const watchersEyeModValues = z
    .array(
        z.object({
            signatureValue: z.string(),
            mod: z.string(),
            modCount: z.number(),
            listings: z.number(),
            cheapest: z
                .number()
                .nullable()
                .describe(
                    "The lowest spike-protected lowest ask of the mod's markets: each market's first of its lowest ask, 10th percentile and lower quartile that is at least half its median, else its median",
                ),
            medianAsk: z.number().nullable(),
            sales: z.number(),
            saleMedian: z.number().nullable(),
        }),
    )
    .nullable()
    .describe(
        "For a unique whose mods come from a pool (kinds watchers-eye, loreweave): each mod's value per mod count. Every item counts once for each of its mods at its full price, so these totals exceed the item's. Listings and asks are from the latest hour; likely sales and their median last ask cover the period, in the display currency. Open a mod's own market with its `signatureValue` as `value`. Lists and variants show such a unique as one market with an empty `value`.",
    );

export const operations = [
    serverStatusOperation,
    defineOperation({
        family: "game-data",
        path: "/poe2/tamed-beasts",
        name: "list_poe2_tamed_beasts",
        description:
            "Search companions by name or area, rarity, act and maximum base Spirit percentage. Sort by name, rarity, first area or lowest variant cost. Includes encounter areas and art. Empty percentages mean unavailable client data.",
        ui: "/2/game-data/tamed-beasts",
        method: "get",
        access: "public",
        readOnly: true,
        input: beastFilters,
        output: tamedBeastsSchema,
        execute: listTamedBeasts,
    }),
    defineOperation({
        family: "collectors",
        path: "/items",
        name: "list_collector_items",
        description:
            "Browse PoE 1 alternate artwork and Demigods. Rarity defaults to unique. Sort by name or by the lowest comparable ask across each item's matching artworks, using recent PC Standard exchange rates. Each artwork includes its latest observed merchant asks per currency, likely sales over 30 days, and a dated historical ask in mirrors when available. A null market means no observations are available. Garena copies share the artwork's market.",
        ui: "/1/collectors",
        method: "get",
        access: "public",
        readOnly: true,
        input: collectorFilters,
        output: collectorResult,
        execute: (input, context) => loadCollectorGallery(context.db, input),
    }),
    defineOperation({
        family: "boss-rota",
        path: "/analyze",
        name: "analyze_boss_rota_log",
        description:
            "Value manually counted drops against a solo rota's starting prices and entry bill. Compare each count with its lower binomial median and estimate net per hour using the supplied kill time in seconds.",
        ui: "/1/boss-rota",
        method: "post",
        access: "public",
        readOnly: true,
        input: analyzeRotaSchema,
        output: rotaAnalysisSchema,
        execute: analyzeRotaLog,
    }),
    defineOperation({
        family: "boss-rota",
        path: "/profits",
        name: "get_boss_rota_profits",
        description:
            "Filter and sort solo PoE 1 boss profits. Each kill consumes one entry set and awards one instance's loot. Craftable invitations prefer uncorrupted asks. Each invitation quantity input scales that boss's independent additional drop chances, capped at 100%. Returns chaos values, the league's Divine Orb rate, drop pools, item markets, and the chance total loot exceeds cost after 1, 5, 10, 50 and 100 runs. Odds use priced drops only. A missing entry price leaves profit and odds unknown.",
        ui: "/1/boss-rota",
        method: "get",
        access: "public",
        readOnly: true,
        input: bossRotaInputSchema,
        output: bossRotaResultSchema,
        execute: (input, context) => loadBossRota(context.db, input),
    }),
    ...bossRotaAlertOperations,
    ...bossRotaLogOperations,
    ...calculatorOperations,
    ...craftingGraphOperations,
    ...craftingMethodProjectOperations,
    ...craftingPresetOperations,
    ...recombinatorCraftingOperations,
    ...craftingWorkbenchOperations,
    ...craftingCloudOperations,
    ...craftingItemQueryOperations,
    ...craftingMarketOperations,
    ...craftingTradeOperations,
    ...craftingBuyInOperations,
    ...craftingRulesetOperations,
    ...craftingWorkspaceOperations,
    ...idolPlannerOperations,
    ...preferenceOperations,
    defineOperation({
        ...shared,
        family: "recombinator",
        path: "/catalog",
        name: "get_recombinator_catalog",
        ui: "/1/recombinator",
        description:
            "Read the exact equipment, modifier, and preparation-recipe catalog loaded by the simulator.",
        input: EmptySchema,
        output: z.object({ catalog: recombinatorCatalogSchema }),
        execute: async (_, context) => ({ catalog: await context.loadCatalog() }),
    }),
    defineOperation({
        ...saved,
        path: "/list",
        name: "list_idol_sets",
        method: "get",
        readOnly: true,
        description:
            "List all saved sets owned by the authenticated account, including their inventory and placements.",
        input: EmptySchema,
        output: z.object({ sets: z.array(SavedSetSchema) }),
        execute: (_, context) => listSavedSets(context),
    }),
    defineOperation({
        ...saved,
        path: "/get",
        name: "get_idol_set",
        method: "get",
        readOnly: true,
        description: "Read one saved set owned by the authenticated account.",
        input: SetIdSchema,
        output: SavedSetSchema,
        execute: ({ setId }, context) => getSavedSet(context, setId),
    }),
    defineOperation({
        ...saved,
        path: "/create",
        name: "create_idol_set",
        description: "Create and activate an empty saved set for the authenticated account.",
        input: CreateSetSchema,
        output: SavedSetSchema,
        execute: (input, context) => createSavedSet(context, input),
    }),
    defineOperation({
        ...saved,
        path: "/update",
        name: "update_idol_set",
        description: "Rename, select, or change a saved set's map device and unlocks.",
        input: UpdateSetSchema,
        output: SavedSetSchema,
        execute: (input, context) => updateSavedSet(context, input),
    }),
    defineOperation({
        ...saved,
        path: "/delete",
        name: "delete_idol_set",
        description: "Delete a saved set owned by the authenticated account.",
        input: SetIdSchema,
        output: OkSchema,
        execute: ({ setId }, context) => deleteSavedSet(context, setId),
    }),
    defineOperation({
        ...saved,
        path: "/edit",
        name: "edit_saved_idol_set",
        description:
            "Edit a saved set's inventory, placements, map device or unlocks, or duplicate it. Uses the browser planner's command rules. Use create/update/delete for set metadata.",
        input: z.object({ command: PlannerCommandSchema }),
        output: SavedSetSchema.extend({ ids: z.array(z.string()) }),
        execute: ({ command }, context) => editSavedSet(context, command),
    }),
    defineOperation({
        ...shared,
        method: "post",
        readOnly: false,
        path: "/share",
        name: "create_idol_share",
        description: "Publish a share link for a validated planner set and inventory.",
        input: CreateShareSchema,
        output: z.object({ shareId: z.string(), shareUrl: z.url() }),
        execute: (input, context) => createPlannerShare(context, input),
    }),
    defineOperation({
        ...shared,
        path: "/share",
        name: "get_idol_share",
        description: "Read a public shared planner set.",
        input: GetShareSchema,
        output: SharedSetSchema,
        execute: (input, context) => getPlannerShare(context, input),
    }),
    defineOperation({
        ...shared,
        path: "/prices",
        name: "get_scarab_prices",
        description: "Read cached scarab prices for the selected league.",
        input: LeaguePriceSchema,
        output: ScarabPricesDataSchema,
        execute: (input, context) => getScarabPrices(context, input),
    }),
    defineOperation({
        ...shared,
        family: "account",
        path: "/me",
        name: "get_account",
        access: "account",
        ui: "/account",
        description: "Read the authenticated account's profile and role.",
        input: EmptySchema,
        output: z.object({
            user: z.object({
                id: z.string(),
                name: z.string(),
                email: z.string(),
                role: z.string(),
            }),
        }),
        execute: (_, context) => ({ user: context.caller! }),
    }),
    defineOperation({
        ...shared,
        family: "arbitrage",
        path: "/poe2/exchange",
        name: "get_poe2_exchange_routes",
        ui: "/2/arbitrage?tab=exchange",
        description:
            "Rank up to 100 PoE 2 exchange loops or two-step purchases against direct trades by percentage gain. Each trade includes its average and low/high rates. Hourly history shows six hours of gain, volume share and rates in trade order, direct comparison last. Uses whole quantities and a per-leg buffer (%). maxShare caps the share of latest hourly volume needed. minWins requires positive hours out of six and a positive latest hour. Set it to zero to include losses. Excludes gold and cannot predict fills.",
        input: exchangeRouteOptions,
        output: exchangeRouteResult,
        execute: (input, context) => loadExchangeRoutes(context.db, input),
    }),
    defineOperation({
        ...shared,
        family: "arbitrage",
        path: "/market",
        name: "get_arbitrage_market",
        ui: "/1/arbitrage",
        description:
            "Read available leagues, recipes, and the market snapshot used by either game's arbitrage page.",
        input: z.object({ game: ArbitrageGameSchema, league: z.string().max(100).optional() }),
        output: z.object({
            game: ArbitrageGameSchema,
            leagues: z.array(z.string()),
            league: z.string(),
            recipes: z.array(VendorRecipeSchema),
            snapshot: MarketSnapshotSchema.nullable(),
            error: z.string().nullable(),
        }),
        execute: ({ game, league }, context) =>
            loadArbitrageMarket(context.db, game, league ?? null),
    }),
    defineOperation({
        ...shared,
        family: "arbitrage",
        path: "/cluster-jewels/market",
        name: "get_cluster_recipe_market",
        ui: "/1/arbitrage",
        description:
            "Read the PoE 1 PC lowest merchant-tab chaos ask of every outcome of the 5-for-1 Cluster Jewel recipe, each rollable enchantment at each passive count, in the item level band holding `itemLevel` (default 84). Outcomes keyed `<skill id>:<passive count>`; those with no ask in the last 24 completed hours are left out. An outcome's `input` is the lower quartile of its asks across listing currencies, the price inputs are bought at, given only with more than 8 listings. Leagues are the PoE 1 exchange's, as on the arbitrage page. `divine` is the exchange's chaos per Divine Orb, for showing asks in divines.",
        input: z.object({
            league: z.string().max(100).optional(),
            itemLevel: ClusterRecipeItemLevelSchema.optional(),
        }),
        output: z.object({
            leagues: z.array(z.string()),
            league: z.string(),
            itemLevel: ClusterRecipeItemLevelSchema,
            snapshot: ClusterRecipeSnapshotSchema.nullable(),
            error: z.string().nullable(),
        }),
        execute: ({ league, itemLevel }, context) =>
            loadClusterRecipeMarket(context.db, league ?? null, itemLevel ?? 84),
    }),
    defineOperation({
        ...shared,
        family: "arbitrage",
        path: "/forbidden-jewels/market",
        name: "get_forbidden_identify_market",
        ui: "/1/arbitrage",
        description:
            "Read the PoE 1 PC lowest merchant-tab chaos ask of each unidentified Forbidden Flame and Forbidden Flesh market (`ilvl 86-` from the Searing Exarch and Eater of Worlds, `ilvl 87+` from their Uber versions) and of each identified jewel by allocated notable, all corrupted, from the last 24 completed hours; markets without an ask are left out. An unidentified market's `input` is the lower quartile of its asks across listing currencies, given only with more than 8 listings. Leagues are the PoE 1 exchange's, as on the arbitrage page. `divine` is the exchange's chaos per Divine Orb, for showing asks in divines.",
        input: z.object({ league: z.string().max(100).optional() }),
        output: z.object({
            leagues: z.array(z.string()),
            league: z.string(),
            snapshot: ForbiddenIdentifySnapshotSchema.nullable(),
            error: z.string().nullable(),
        }),
        execute: ({ league }, context) => loadForbiddenIdentifyMarket(context.db, league ?? null),
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/",
        name: "get_season_market",
        ui: "/1/market/currency",
        description:
            "Read season market rows with the UI's filters and pagination; category `all` lists every unique, currency and other item category. Without `corruption`, the `weapons`, `armour`, `accessories` and `forbidden` categories list uncorrupted markets and the others any corruption; the returned `filters` carry the applied value. The `forbidden` category lists Forbidden Flame and Forbidden Flesh (kind `forbidden-jewel`, `value` the allocated ascendancy notable), which `jewels` leaves out, all on one page. The crafting base categories (`armour-bases`, `weapon-bases`, `accessory-bases`, `flask-bases`, `cluster-jewel-bases`) list clean normal, magic and rare equipment (kind `base`) per base, with `value` naming its item level band, links, quality band or Cluster Jewel skill and passive count (e.g. `ilvl 86+ · 6 links · Quality 30%+`). With an item, returns that item's history and every variant of it in the period instead of rows; history merges every listing currency at each hour's exchange rate into `historyUnit`, whatever `currency` is.Rows and an item without `links` merge every link count; `links` (0 for under 5, 5 or 6) reads one linked-socket market of a unique, as poe.ninja splits body armours and two-handed weapons. Skill gems (kind `gem`) list one market per gem, level band, quality band and corruption state, with `value` naming the bands (e.g. `Level 20 (max) · Quality 20%`, or `Level 21 · Quality 20% · Twice corrupted` for a twice corrupted gem); `gemLevel`, `gemQuality` and `gemCorruption` (`none`, `once`, `twice`) include or exclude bands, `corruption` does not apply to them, and `gemTransfigured` and `gemVaal` keep only transfigured or Vaal gems, or only others. Tier and Nightmare maps (kind `map`, item `Map (Tier 16)` or `Nightmare Map`) list one market per base, corruption, identification, mod count band, delirium, league content suffixes (Mirror of Delirium, Mirage, Viridian Wildwood, a buried Sentinel or an Evocator), influence (Shaper, Elder, Elder Guardian for any guardian, or Memory, and Citadel for any Conqueror's Citadel alongside it) and, for tier 16 and Nightmare maps, Atlas Drops band, with `value` naming them (e.g. `8 mods · Atlas Drops 100–119% · Delirium 40%`, `Unidentified · Delirium 0%`, `1–6 mods · Atlas Drops 60–79% · Delirium 0% · Mirage · Apex Sentinel`, `1–6 mods · Delirium 0% · Memory`, or `1–6 mods · Delirium 0% · Memory · Citadel`); `mapMods`, `mapAtlasDrops`, `mapDelirium`, `mapContent` and `mapInfluence` include or exclude bands.",
        input: marketFiltersSchema,
        output: z.object({
            filters: marketFiltersSchema,
            seasons: z.array(season),
            season: season.optional(),
            rows: z.array(marketListRow),
            hasMore: z.boolean(),
            baseDescription: z
                .string()
                .nullable()
                .describe("With a crafting base item, its item class, attributes and level"),
            exchange: z
                .array(marketExchangeListRowSchema)
                .describe(
                    "Items on the exchange, dearest first, priced in `exchangeUnit`; their stash listings are left out of rows. Read one with get_season_exchange_item",
                ),
            exchangeUnit: marketExchangeUnitSchema,
            chaosRates: z
                .record(z.string(), z.number())
                .describe(
                    "Chaos per unit of each listing currency on the page, at the season's latest hour",
                ),
            variants: z
                .array(
                    marketRow
                        .pick({
                            itemKey: true,
                            name: true,
                            baseType: true,
                            frameType: true,
                            identified: true,
                            corrupted: true,
                            signatureKind: true,
                            signatureValue: true,
                            signatureData: true,
                        })
                        .extend({
                            periodSales: z.number(),
                            latestHour: z
                                .number()
                                .describe("The latest hour in the period the variant was listed"),
                            listingCount: z.number().describe("Listings in `latestHour`"),
                            prices: marketRow.shape.prices.describe(
                                "Asking prices per listing currency in `latestHour`",
                            ),
                            links: z
                                .number()
                                .nullable()
                                .describe(
                                    "5 or 6 linked sockets, 0 for fewer; null for the market merging every link count (pass it as `links` to read one)",
                                ),
                        }),
                )
                .describe(
                    "The item's markets, plus the same unique's markets in the other identification state (unidentified uniques are keyed unid:<icon>). A market with 5- or 6-link copies also lists each link count. Without an item, the `temples` category lists every Chronicle of Atzoatl market here at once and leaves `rows` empty",
                ),
            modValues: watchersEyeModValues,
            priceRates: priceRates("at the season's latest hour"),
            historyUnit,
            priceTrend: marketPriceTrendSchema
                .nullable()
                .describe(
                    "With an item, the spike-protected lowest ask of `history` in `currency`, merging every listing currency at each hour's exchange rate: the first of the lowest ask, 10th percentile and lower quartile that is at least half the median, else the median; null otherwise",
                ),
            history: z.array(
                marketRow.extend({
                    merged: mergedMarketPriceSchema
                        .nullable()
                        .describe(
                            "Asking prices from every listing currency, each converted at this hour's exchange rate into `historyUnit`",
                        ),
                    mergedSales: mergedMarketPriceSchema
                        .nullable()
                        .describe("Last asks of likely sales, converted like `merged`"),
                    mergedDelisted: mergedMarketPriceSchema
                        .nullable()
                        .describe(
                            "Last asks of removals that are not likely sales, relists or undecided, converted like `merged`",
                        ),
                    priceRates: priceRates("at this hour"),
                }),
            ),
        }),
        execute: async (filters, context) => {
            return getMarketData(context.db, filters, filters.item ? "history" : "list");
        },
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/rankings",
        name: "get_exchange_rankings",
        ui: "/1/market/rankings",
        description:
            "Rank PoE 1 or PoE 2 exchange items by their worst same-age return in up to three earlier leagues. Prices and turnover are in Divine Orbs. Returns are fractions. Check status and passed before using live results. Use days=7 for one week or supply hour and endHour. Weekly holds check direct Divine returns after costs at offsets -12, -6, 0 and +6 hours by default. Use timing=yes or no to override. Set hour to replay with subsequent six-hour entry and exit prices.",
        input: rankingInput,
        output: rankingResult,
        execute: (input, context) => getExchangeRankings(context.db, input),
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/rankings/chart",
        name: "get_exchange_ranking_chart",
        ui: "/1/market/rankings",
        description:
            "Compare one exchange item in Divine Orbs from hour through endHour across the selected and earlier leagues. Missing prices remain null.",
        input: rankingChartInput,
        output: rankingChartResult,
        execute: (input, context) => getExchangeRankingChart(context.db, input),
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/exchange-item",
        name: "get_season_exchange_item",
        ui: "/1/market/currency",
        description:
            "Read one currency exchange item by item ID in either game. Includes its price in `unit`, trends in that unit and Divine Orbs over 24 hours, 12 six-hour blocks and 7 days, volume and most traded pair, plus hourly history through its chaos, divine and exalted pairs and eight other most traded pairs. An empty league prefers the active softcore challenge.",
        input: marketExchangeItemInputSchema,
        output: z.object({
            realm: z.string(),
            league: z.string(),
            seasons: z.array(season).describe("Leagues with exchange data, active leagues first"),
            latestHour: z.number().describe("The latest completed hour"),
            historyStart: z.number().describe("The first hour of `history`"),
            unit: marketExchangeUnitSchema,
            item: marketExchangeRowSchema
                .nullable()
                .describe("Null for an item ID outside the game's exchange item catalogue"),
            divine: z
                .number()
                .nullable()
                .describe("Exchange units per Divine Orb, as the list prices it, for display"),
            priceRates: priceRates("as the list prices them"),
            history: z.object({
                prices: z
                    .array(
                        z.object({
                            hour: z.number(),
                            price: z.number().nullable(),
                            currencyRates: z.record(z.string(), z.number()).optional(),
                            divineRate: z
                                .number()
                                .nullable()
                                .describe("Exchange units per Divine Orb at this hour"),
                            low: z.number().nullable(),
                            high: z.number().nullable(),
                            p25: z.number().nullable(),
                            p75: z.number().nullable(),
                            via: z.string().nullable(),
                            units: z.number(),
                        }),
                    )
                    .describe(
                        "Each hour the item traded, oldest first: its volume-weighted price in the exchange unit (directly or through `via`; null when only `lowVolume` pairs traded, since they do not set it), the hour's lowest and highest rates of that pair in the exchange unit (scaled by `via`'s price), their interquartile range estimated from those rates and the volume-weighted price (null at 8 units or fewer on that pair), and units traded across its pairs",
                    ),
                pairs: z
                    .array(
                        z.object({
                            quoteId: z.string(),
                            name: z.string(),
                            hours: z.array(
                                z.object({
                                    hour: z.number(),
                                    rate: z.number(),
                                    low: z.number().nullable(),
                                    high: z.number().nullable(),
                                    p25: z.number().nullable(),
                                    p75: z.number().nullable(),
                                    units: z.number(),
                                }),
                            ),
                            divine: z
                                .number()
                                .nullable()
                                .optional()
                                .describe("Divine Orbs per item at the newest pair observation"),
                            lowVolume: z
                                .boolean()
                                .describe(
                                    "Below a tenth of the busiest core pair by active hours or traded item units. Hidden by default",
                                ),
                        }),
                    )
                    .describe(
                        "Each pair, most traded first: per traded hour, units of the other item per unit (volume-weighted, lowest, highest and estimated interquartile range) and units of this item traded",
                    ),
            }),
        }),
        execute: (input, context) => getMarketExchangeItem(context.db, input),
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/poe2-exchange",
        name: "get_poe2_season_exchange",
        ui: "/2/market/currency",
        description:
            "Read the PoE 2 season market by category, including Conquerors, Forgemarks and lineage gems, priced in exalted, dearest first. Each row has trends in exalted and divine over 24 hours, 12 six-hour blocks and 7 days, volume and most traded pair. Read one with get_season_exchange_item and realm `poe2`. An empty league prefers the active softcore challenge.",
        input: poe2MarketFiltersSchema,
        output: z.object({
            filters: poe2MarketFiltersSchema,
            seasons: z.array(season),
            season: season.optional(),
            unit: marketExchangeUnitSchema,
            divine: z.number().nullable().describe("Exalted per Divine Orb, for display"),
            priceRates: priceRates("as the rows price them"),
            orbRates: orbRatesSchema,
            rows: z.array(marketExchangeListRowSchema),
            uniqueItems: z
                .array(z.object({ name: z.string(), base: z.string() }))
                .describe(
                    "Unpriced PoE 2 catalog entries matching the search by unique name or base type",
                ),
        }),
        execute: (input, context) => getPoe2MarketExchange(context.db, input),
    }),
    defineOperation({
        ...shared,
        family: "market",
        path: "/watch-list-prices",
        name: "get_watch_list_prices",
        method: "post",
        ui: "/1/market/lists",
        description:
            "Price watched markets in one season: exchange items as get_season_market's `exchange` rows price them (realm `poe2` prices in exalted), exchange pairs at their newest hourly rate with 24-hour and 7-day changes, and PoE 1 stash markets as its `rows` do. Pass the entries of get_watch_lists, or any entries; PoE 2 has no stash markets, so they are left out. Markets with no data in the season are absent. An empty league reads the latest season.",
        input: watchListPricesInputSchema,
        output: z.object({
            league: z.string(),
            seasons: z.array(season),
            latestHour: z.number(),
            exchangeUnit: marketExchangeUnitSchema,
            exchange: z.array(marketExchangeListRowSchema),
            stash: z.array(marketListRow),
            pairs: z.array(watchPairRateSchema),
            chaosRates: z
                .record(z.string(), z.number())
                .describe(
                    "Chaos per unit of each listing currency of the stash markets, at the season's latest hour",
                ),
            priceRates: priceRates("at the season's latest hour"),
        }),
        execute: (input, context) => getWatchListMarkets(context.db, input),
    }),
    ...watchListOperations,
];

export function getOperation(name: string) {
    return operations.find((operation) => operation.name === name);
}
