import { fileURLToPath } from "node:url";
import { MySqlContainer, type StartedMySqlContainer } from "@testcontainers/mysql";
import { and, eq, getTableName, inArray, sql } from "drizzle-orm";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { type Connection, createConnection, type RowDataPacket } from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import type { TDatabase } from "~/db/client";
import { stashGame, stashTableName } from "~/db/helpers/stash-game";
import { findBossStashQuotes } from "~/db/queries/boss-rota.queries";
import {
    findCraftingRecipeListings,
    findJewelListings,
    type RecipeAsk,
} from "~/db/queries/crafting-recipes.queries";
import {
    getMarketData,
    getMarketExchangeItem,
    getMarketExchangeLeagues,
    getMarketExchangePrices,
    getPoe2MarketExchange,
    getWatchListMarkets,
    refreshExchangeSummaries,
} from "~/db/queries/market.queries";
import {
    upsertStashCurrencyHourly,
    upsertStashUniqueHourly,
} from "~/db/queries/stash-ingest.queries";
import { writeStashUniqueHourly } from "~/db/queries/stash-market.queries";
import { relockStashMarketPrices } from "~/db/queries/stash-market-price.queries";
import { refreshStashRollups, utcDay } from "~/db/queries/stash-rollups.queries";
import { tStashCurrencyDaily } from "~/db/schema/stash.currency-daily";
import { tStashCurrencyHourly } from "~/db/schema/stash.currency-hourly";
import { tStashCurrencyMarket } from "~/db/schema/stash.currency-market";
import { tStashHourCoverage } from "~/db/schema/stash.hour-coverage";
import { tStashMarketDaily } from "~/db/schema/stash.market-daily";
import {
    type TStashUniqueHourlyI,
    tStashMarket,
    tStashMarketHour,
    tStashUniqueHourly,
} from "~/db/schema/stash.unique-hourly";
import { yellowBeastMarket } from "~/lib/crafting-yellow-beasts";
import { marketExchangeItemId } from "~/lib/market-exchange.server";
import { marketProtectedAsk, mergeMarketPrices } from "~/lib/market-price-merge";
import { getExchangeRankingChart, getExchangeRankings } from "~/operations/exchange-ranking.server";
import { getServerStatus } from "~/operations/server-status.server";
import { bossRotaInputSchema } from "~/schemas/boss-rota";
import { rankingInput } from "~/schemas/exchange-ranking";
import { marketFiltersSchema } from "~/schemas/market";
import { watchListPricesInputSchema } from "~/schemas/watch-lists";
import { loadBossRota } from "~/services/boss-rota.server";

const hour = 1_792_836_000;
const uniqueHourly = stashTableName("poe1", "unique_hourly");
const marketHours = getTableName(tStashMarketHour.poe1);
let container: StartedMySqlContainer;
let connection: Connection;
let db: MySql2Database;
const statements: Array<{ sql: string; params: unknown[] }> = [];
const rowsStatement = () => statements.find((query) => query.sql.includes("`latest_hour`"))!;

/** Stores market hours, as ingest does, without refreshing the rollups that read them. */
async function insertMarket(rows: TStashUniqueHourlyI | TStashUniqueHourlyI[]) {
    for (const [game, gameRows] of Map.groupBy([rows].flat(), (row) => stashGame(row.realm)))
        await writeStashUniqueHourly(db as unknown as TDatabase, game, gameRows);
}

/** Seeds write hourly rows directly, so rebuild the rollups ingest keeps before reading. */
async function marketData(...args: Parameters<typeof getMarketData>) {
    const logged = statements.length;
    await refreshStashRollups(db as unknown as TDatabase);
    statements.length = logged;
    return getMarketData(...args);
}

beforeAll(async () => {
    // Start the container on the real clock. Testcontainers holds a lock file every e2e test
    // process shares while it starts, stamped with `Date`: stamped in the past, other processes
    // judge it stale and take it, and this start fails with ECOMPROMISED.
    container = await new MySqlContainer("mysql:8.4").withDatabase("market_query_test").start();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date((hour + 3600) * 1000));
    connection = await createConnection(container.getConnectionUri());
    db = drizzle({
        client: connection,
        logger: { logQuery: (query, params) => statements.push({ sql: query, params }) },
    });
    await migrate(db, {
        migrationsFolder: fileURLToPath(new URL("../../app/db/migrations", import.meta.url)),
    });
    for (const realm of ["pc", "poe2"])
        for (const [league, latestHour] of [
            ["Current", hour],
            ["Previous", hour - 86400],
        ] as const)
            await insertMarket(
                Array.from({ length: 400 }, (_, index) => ({
                    realm,
                    league,
                    hour: latestHour - Math.floor(index / 20) * 3600,
                    itemKey: `Item ${index % 20}`,
                    identified: true,
                    tab: "merchant" as const,
                    baseType: "Leather Belt",
                    frameType: 3,
                    listingCount: 1,
                    uniqueSellers: 1,
                    firstSeenAt: "2026-10-24T00:00:00Z",
                    lastSeenAt: "2026-10-24T00:00:00Z",
                })),
            );
    await db.execute(sql`ANALYZE TABLE ${tStashMarket.poe1}, ${tStashMarketHour.poe1}`);
    statements.length = 0;
});

afterAll(async () => {
    await connection?.end();
    await container?.stop();
    vi.useRealTimers();
});

it("discovers season boundaries without scanning every hourly observation", async () => {
    statements.length = 0;
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Missing" }),
    );
    expect(result.seasons).toEqual([
        { league: "Current", firstHour: hour - 19 * 3600, latestHour: hour },
        { league: "Previous", firstHour: hour - 86400 - 19 * 3600, latestHour: hour - 86400 },
    ]);
    expect(result.rows).toEqual([]);
    // Seasons come from the hour coverage rollup, which keeps hours whose rows left the database.
    const seasonQueries = statements.filter(
        ({ sql: query, params }) =>
            query.includes(getTableName(tStashHourCoverage.poe1)) && params.includes("uniques"),
    );
    expect(seasonQueries).toHaveLength(1);
    expect(
        statements.filter(
            ({ sql: query }) => query.includes(uniqueHourly) && /\bmin\(/i.test(query),
        ),
    ).toEqual([]);
});

it("fetches full item records by primary key only after selecting the market page", async () => {
    statements.length = 0;
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Current" }),
    );
    expect(result.rows).toHaveLength(20);
    expect(result.rows.every((row) => row.hour === hour && row.rank === 1)).toBe(true);
    const query = rowsStatement();
    const [plan] = await connection.query<RowDataPacket[]>(`EXPLAIN ${query.sql}`, query.params);
    // Each listed market joins only its latest hour's row by the market hours' primary key.
    expect(plan).toContainEqual(
        expect.objectContaining({ table: marketHours, type: "eq_ref", key: "PRIMARY" }),
    );
    const records = statements.find(
        (entry) => entry.sql.startsWith("select `realm`") && entry.sql.includes(uniqueHourly),
    )!;
    const [recordPlan] = await connection.query<RowDataPacket[]>(
        `EXPLAIN ${records.sql}`,
        records.params,
    );
    expect(recordPlan).toContainEqual(
        expect.objectContaining({ table: marketHours, type: "eq_ref", key: "PRIMARY" }),
    );
});

it.each([
    {},
    { identification: "true" },
    { category: "accessories", identification: "true", corruption: "false" },
])("aggregates the period from daily rollups, not hourly rows (filters %j)", async (filters) => {
    statements.length = 0;
    await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Current", ...filters }),
    );
    const query = rowsStatement();
    const [plan] = await connection.query<RowDataPacket[]>(`EXPLAIN ${query.sql}`, query.params);
    const aggregate = plan.find((row) => row.select_type === "DERIVED");
    expect(aggregate?.table).toBe("qsPoeBoats__stash_poe1_market_daily");
});

it("reads one category's daily rows from the base-type index", async () => {
    await insertMarket(
        Array.from({ length: 300 }, (_, index) =>
            observation({
                league: "Categories",
                itemKey: `Fossil ${index}`,
                baseType: index < 3 ? "Leather Belt" : "Jagged Fossil",
                frameType: index < 3 ? 3 : 5,
            }),
        ),
    );
    await refreshStashRollups(db as unknown as TDatabase);
    await db.execute(sql`ANALYZE TABLE ${tStashMarketDaily.poe1}`);
    statements.length = 0;
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Categories", category: "accessories" }),
    );
    expect(result.rows.map((row) => row.itemKey)).toEqual(["Fossil 0", "Fossil 1", "Fossil 2"]);
    const query = rowsStatement();
    const [plan] = await connection.query<RowDataPacket[]>(`EXPLAIN ${query.sql}`, query.params);
    const aggregate = plan.find((row) => row.select_type === "DERIVED");
    expect(aggregate?.key).toBe("stash_market_daily_base_idx");
    expect(String(aggregate?.Extra)).toMatch(/Using index/);
});

it.each(["Item", "Leather"])("searches names, item keys and base types (%s)", async (q) => {
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Current", q }),
    );
    expect(result.rows).toHaveLength(20);
});

it("reads status coverage from hourly rollups without scanning hourly tables", async () => {
    await refreshStashRollups(db as unknown as TDatabase);
    statements.length = 0;
    const result = await getServerStatus(db as unknown as TDatabase);
    expect(
        result.coverage.find(
            (row) => row.stream === "uniques" && row.realm === "pc" && row.league === "Current",
        ),
    ).toMatchObject({ firstHour: hour - 19 * 3600, latestHour: hour, hours: 20, rows: 400 });
    // PoE 1 covers currency, uniques and equipment; PoE 2 has no equipment cohorts.
    expect(
        statements.filter((query) => /stash_poe[12]_hour_coverage/.test(query.sql)),
    ).toHaveLength(5);
    expect(
        statements.some((query) => /stash_poe[12]_(unique|currency|cohort)_hourly/.test(query.sql)),
    ).toBe(false);
});

it("commits overlapping currency batches from separate connections without losing zero volumes", async () => {
    const other = await createConnection(container.getConnectionUri());
    const otherDb = drizzle({ client: other });
    const rows = Array.from({ length: 401 }, (_, index) => ({
        realm: "pc",
        league: "Concurrent",
        marketId: `chaos|pair:${String(index).padStart(4, "0")}`,
        hour,
        volumeTraded: { chaos: 0 },
        lowestRatio: { chaos: 1 },
    }));
    try {
        for (let run = 0; run < 3; run++) {
            const written = await Promise.all([
                upsertStashCurrencyHourly(db as unknown as TDatabase, rows),
                upsertStashCurrencyHourly(otherDb as unknown as TDatabase, rows.toReversed()),
            ]);
            expect(written).toEqual([401, 401]);
        }
        const stored = await db
            .select()
            .from(tStashCurrencyHourly.poe1)
            .where(eq(tStashCurrencyHourly.poe1.league, "Concurrent"));
        expect(stored).toHaveLength(401);
        expect(
            stored.every((row) => row.volumeTraded?.chaos === 0 && row.lowestRatio?.chaos === 1),
        ).toBe(true);
    } finally {
        await other.end();
    }
});

it("recovers an actual MySQL deadlock victim by replaying its autocommitted batch", async () => {
    const blocker = await createConnection(container.getConnectionUri());
    const observer = await createConnection(container.getConnectionUri(true));
    const rows = Array.from({ length: 30 }, (_, index) => ({
        realm: "pc",
        league: "Deadlock",
        hour,
        marketId: `chaos|pair:${String(index).padStart(4, "0")}`,
        volumeTraded: { chaos: 1 },
    }));
    await upsertStashCurrencyHourly(db as unknown as TDatabase, rows);
    let writer: Promise<number> | undefined;
    try {
        await blocker.beginTransaction();
        // The writer's first statement records the markets, so the lock cycle forms there.
        await blocker.query(
            "SELECT marketId FROM qsPoeBoats__stash_poe1_currency_market WHERE realm = 'pc' AND league = 'Deadlock' AND marketId >= 'chaos|pair:0001' FOR UPDATE",
        );
        writer = upsertStashCurrencyHourly(
            db as unknown as TDatabase,
            rows.slice(0, 2).map((row) => ({ ...row, volumeTraded: { chaos: 0 } })),
        );
        // Observe the first wait before closing the lock cycle; the smaller writer is the victim.
        await expect
            .poll(async () => {
                const [waits] = await observer.query<RowDataPacket[]>(
                    "SELECT COUNT(*) AS n FROM performance_schema.data_lock_waits",
                );
                return Number(waits[0]?.n);
            })
            .toBeGreaterThan(0);
        await blocker.query(
            "UPDATE qsPoeBoats__stash_poe1_currency_market SET firstHour = firstHour - 1 WHERE realm = 'pc' AND league = 'Deadlock' AND marketId = 'chaos|pair:0000'",
        );
        await blocker.commit();
        expect(await writer).toBe(2);
        const stored = await db
            .select()
            .from(tStashCurrencyHourly.poe1)
            .where(
                and(
                    eq(tStashCurrencyHourly.poe1.league, "Deadlock"),
                    eq(tStashCurrencyHourly.poe1.marketId, "chaos|pair:0000"),
                ),
            );
        expect(stored[0]?.volumeTraded?.chaos).toBe(0);
    } finally {
        await blocker.rollback();
        await Promise.allSettled(writer ? [writer] : []);
        await blocker.end();
        await observer.end();
    }
});

it("starts list windows at UTC midnight of the window's first day", async () => {
    const firstDay = utcDay(hour - 7 * 86400 + 3600);
    await insertMarket([
        observation({ league: "Window", hour: firstDay - 3600, likelySales: 10 }),
        observation({ league: "Window", hour: firstDay + 3600, likelySales: 3 }),
        observation({ league: "Window", hour, likelySales: 1 }),
    ]);
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Window" }),
    );
    expect(result.rows).toMatchObject([{ itemKey: "Example", periodSales: 4, hour }]);
});

it("keeps daily rollups, exchange markets and coverage current through the ingest writers", async () => {
    const read = (filters: Record<string, unknown>) =>
        getMarketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league: "Ingested", ...filters }),
            "list",
        );
    const previousDay = utcDay(hour) - 3600;
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        observation({ league: "Ingested", hour: previousDay, likelySales: 2 }),
        observation({ league: "Ingested", hour, likelySales: 1 }),
    ]);
    expect((await read({})).rows).toMatchObject([{ periodSales: 3 }]);
    // A re-pushed hour replaces its totals, and a correction to an earlier day updates that day.
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        observation({ league: "Ingested", hour, likelySales: 5 }),
    ]);
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        observation({ league: "Ingested", hour: previousDay, likelySales: 0 }),
    ]);
    expect((await read({})).rows).toMatchObject([{ periodSales: 5 }]);

    const exchange = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "Ingested",
        marketId,
        hour: at,
        volumeTraded,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        exchange("chaos|divine", hour, { chaos: 1 }),
    ]);
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        exchange("chaos|divine", hour - 7200, { chaos: 1 }),
        exchange("chaos|divine", hour, { chaos: 2 }),
    ]);
    const markets = await db
        .select()
        .from(tStashCurrencyMarket.poe1)
        .where(eq(tStashCurrencyMarket.poe1.league, "Ingested"));
    expect(markets).toMatchObject([{ marketId: "chaos|divine", firstHour: hour - 7200 }]);
    const coverage = await db
        .select()
        .from(tStashHourCoverage.poe1)
        .where(eq(tStashHourCoverage.poe1.league, "Ingested"));
    expect(
        coverage
            .map(({ stream, hour, rowCount }) => ({ stream, hour, rowCount }))
            .toSorted((a, b) => a.stream.localeCompare(b.stream) || a.hour - b.hour),
    ).toEqual([
        { stream: "currency", hour: hour - 7200, rowCount: 1 },
        { stream: "currency", hour, rowCount: 1 },
        { stream: "uniques", hour: previousDay, rowCount: 1 },
        { stream: "uniques", hour, rowCount: 1 },
    ]);

    // Daily exchange totals sum only hours where both sides traded; a re-pushed hour replaces its share.
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        exchange("alpha|beta", hour - 3600, { alpha: 2, beta: 6 }),
        exchange("alpha|beta", hour, { alpha: 1, beta: 0 }),
    ]);
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        exchange("alpha|beta", hour, { alpha: 1, beta: 4 }),
    ]);
    const totals = await db
        .select()
        .from(tStashCurrencyDaily.poe1)
        .where(eq(tStashCurrencyDaily.poe1.league, "Ingested"));
    expect(
        totals
            .map(({ marketId, day, firstVolume, secondVolume, tradedHours, latestHour }) => ({
                marketId,
                day,
                firstVolume,
                secondVolume,
                tradedHours,
                latestHour,
            }))
            .toSorted((a, b) => a.marketId.localeCompare(b.marketId)),
    ).toEqual([
        {
            marketId: "alpha|beta",
            day: utcDay(hour),
            firstVolume: 3,
            secondVolume: 10,
            tradedHours: 2,
            latestHour: hour,
        },
        {
            marketId: "chaos|divine",
            day: utcDay(hour),
            firstVolume: 0,
            secondVolume: 0,
            tradedHours: 0,
            latestHour: null,
        },
    ]);
});

it("rolls up each item day once per ingest request, after every chunk is stored", async () => {
    // 150 items over two hours of one day: the second chunk repeats items from the first.
    const rows = [hour - 3600, hour].flatMap((at) =>
        Array.from({ length: 150 }, (_, index) =>
            observation({ league: "Chunked", hour: at, itemKey: `Chunk ${index}`, likelySales: 1 }),
        ),
    );
    statements.length = 0;
    await upsertStashUniqueHourly(db as unknown as TDatabase, rows);
    const rollups = statements.filter(
        (query) =>
            query.sql.startsWith("insert into") && query.sql.includes("stash_poe1_market_daily"),
    );
    expect(rollups).toHaveLength(1);
    const daily = await db
        .select({
            itemKey: tStashMarketDaily.poe1.itemKey,
            sales: tStashMarketDaily.poe1.likelySales,
        })
        .from(tStashMarketDaily.poe1)
        .where(eq(tStashMarketDaily.poe1.league, "Chunked"));
    expect(daily).toHaveLength(150);
    expect(daily.every((row) => Number(row.sales) === 2)).toBe(true);
});

it("reads an item's variants through each market's hours", async () => {
    statements.length = 0;
    await getMarketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Current", item: "Item 3" }),
        "history",
    );
    const query = statements.find((entry) => entry.sql.includes("variant_period"))!;
    const [plan] = await connection.query<RowDataPacket[]>(`EXPLAIN ${query.sql}`, query.params);
    expect(plan).toContainEqual(
        expect.objectContaining({ table: marketHours, key: "stash_market_hour_market_idx" }),
    );
    expect(plan).toContainEqual(
        expect.objectContaining({ table: marketHours, type: "eq_ref", key: "PRIMARY" }),
    );
});

function observation(overrides: Partial<TStashUniqueHourlyI>): TStashUniqueHourlyI {
    return {
        realm: "pc",
        league: "Variants",
        hour,
        itemKey: "Example",
        name: "Example",
        identified: true,
        tab: "merchant",
        baseType: "Leather Belt",
        frameType: 3,
        listingCount: 1,
        uniqueSellers: 1,
        firstSeenAt: "2026-10-24T00:00:00Z",
        lastSeenAt: "2026-10-24T00:00:00Z",
        ...overrides,
    };
}

/** Stores one traded hour of a PoE 1 league's Divine Orb to Chaos Orb market. */
function seedDivineRate(league: string, chaosPerDivine: number, at = hour) {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    return upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            realm: "pc",
            league,
            marketId: `${divineId}|${chaosId}`,
            hour: at,
            volumeTraded: { [divineId]: 1, [chaosId]: chaosPerDivine },
        },
    ]);
}

it("shows only merchant tabs, leaving other and untabbed rows unread", async () => {
    const chaos = (count: number, median: number) => ({
        chaos: { count, min: median, median, max: median },
    });
    await insertMarket([
        observation({ league: "Tabs", likelySales: 2, listingCount: 3, prices: chaos(3, 10) }),
        observation({
            league: "Tabs",
            tab: "other",
            likelySales: 5,
            listingCount: 1,
            prices: chaos(1, 40),
        }),
        observation({
            league: "Tabs",
            tab: "",
            hour: hour - 3600,
            likelySales: 7,
            listingCount: 2,
            prices: chaos(2, 20),
        }),
    ]);
    const read = async (input: Record<string, unknown>) => {
        const filters = marketFiltersSchema.parse({ league: "Tabs", currency: "chaos", ...input });
        const list = await marketData(db as unknown as TDatabase, filters, "list");
        const item = await marketData(
            db as unknown as TDatabase,
            { ...filters, item: "Example" },
            "history",
        );
        return {
            sales: list.rows.map((row) => row.periodSales),
            listings: list.rows.map((row) => row.listingCount),
            history: item.history.map((row) => [row.hour, row.listingCount, row.likelySales]),
        };
    };
    expect(await read({})).toEqual({
        sales: [2],
        listings: [3],
        history: [[hour, 3, 2]],
    });
});

it("preserves variant totals, the latest listed observation, and exact item history", async () => {
    const variants = [
        {},
        { identified: false },
        { corrupted: true },
        { signatureKind: "watchers-eye" },
        { signatureValue: "alternate" },
    ];
    await insertMarket(
        variants.flatMap((variant) => [
            observation({
                ...variant,
                hour: hour - 7200,
                name: "Older name",
                likelySales: 3,
                removedCount: 5,
                pendingCount: 7,
            }),
            observation({
                ...variant,
                hour: hour - 3600,
                likelySales: 2,
                prices: { chaos: { count: 1, min: 20, median: 20, max: 20 } },
            }),
            observation({ ...variant, listingCount: 0, likelySales: 4 }),
        ]),
    );
    await insertMarket([
        observation({ realm: "xbox", likelySales: 100 }),
        observation({ league: "Other", likelySales: 100 }),
        observation({ hour: utcDay(hour - 7 * 86400 + 3600) - 3600, likelySales: 100 }),
        observation({ itemKey: "Empty", hour: hour - 3600, listingCount: 0 }),
        observation({ itemKey: "Empty", listingCount: 0 }),
    ]);
    const filters = marketFiltersSchema.parse({ league: "Variants", item: "Example" });
    const result = await marketData(db as unknown as TDatabase, filters);
    expect(result.rows).toHaveLength(6);
    const examples = result.rows.filter((row) => row.itemKey === "Example");
    expect(examples).toHaveLength(5);
    for (const row of examples)
        expect(row).toMatchObject({
            hour: hour - 3600,
            rank: 1,
            periodSales: 9,
            periodRemovals: 5,
            periodPending: 7,
            prices: { chaos: { median: 20 } },
            recentSales: {
                hourly: [...Array<number>(21).fill(0), 3, 2, 4],
                daily: [0, 0, 0, 0, 0, 0, 9],
            },
        });
    expect(result.rows.find((row) => row.itemKey === "Empty")?.hour).toBe(hour);
    expect(result.history.map((row) => row.hour)).toEqual([hour - 7200, hour - 3600, hour]);
    // A market keeps its latest name, so search matches it over the whole window.
    const searched = (
        await marketData(db as unknown as TDatabase, { ...filters, q: "Example" })
    ).rows.filter((row) => row.itemKey === "Example");
    expect(searched).toHaveLength(5);
    expect(searched.every((row) => row.hour === hour - 3600 && row.periodSales === 9)).toBe(true);
    expect((await marketData(db as unknown as TDatabase, { ...filters, q: "Older" })).rows).toEqual(
        [],
    );
});

it("merges link counts on the list and splits them on the item page, alongside mod splits", async () => {
    const armour = (links: number, overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league: "Links",
            itemKey: "Atziri's Splendour",
            name: "Atziri's Splendour",
            baseType: "Sacrificial Garb",
            signatureKind: "unique-mod-split",
            signatureValue: "Armour",
            links,
            ...overrides,
        });
    const chaos = (count: number, median: number) => ({
        chaos: { count, min: median, median, max: median },
    });
    await insertMarket([
        armour(0, { listingCount: 8, likelySales: 1, prices: chaos(8, 50) }),
        armour(5, { listingCount: 3, likelySales: 2, prices: chaos(3, 80) }),
        armour(6, {
            hour: hour - 3600,
            listingCount: 2,
            likelySales: 3,
            prices: chaos(2, 300),
        }),
        armour(6, {
            listingCount: 2,
            likelySales: 1,
            prices: { chaos: { count: 2, min: 320, median: 360, max: 400 } },
        }),
        armour(0, { signatureValue: "ES", listingCount: 4, prices: chaos(4, 20) }),
    ]);
    await seedDivineRate("Links", 80);
    const filters = marketFiltersSchema.parse({ league: "Links", currency: "chaos" });
    const list = await marketData(db as unknown as TDatabase, filters, "list");
    expect(list.rows.map((row) => [row.signatureValue, row.listingCount, row.periodSales])).toEqual(
        [
            ["Armour", 13, 7],
            ["ES", 4, 0],
        ],
    );
    expect(list.rows[0]).not.toHaveProperty("links");
    expect(list.rows[0]!.prices).toMatchObject({ chaos: { count: 13, min: 50, max: 400 } });

    const item = (links?: "0" | "5" | "6") =>
        marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({
                league: "Links",
                currency: "chaos",
                item: "Atziri's Splendour",
                kind: "unique-mod-split",
                value: "Armour",
                links,
            }),
            "history",
        );
    const merged = await item();
    // A market with linked copies is listed merged first, then by link count; one without stays merged only.
    expect(merged.variants.map((row) => [row.signatureValue, row.links, row.periodSales])).toEqual([
        ["Armour", null, 7],
        ["Armour", 6, 4],
        ["Armour", 5, 2],
        ["Armour", 0, 1],
        ["ES", null, 0],
    ]);
    expect(merged.history.map((row) => [row.hour, row.listingCount])).toEqual([
        [hour - 3600, 2],
        [hour, 13],
    ]);
    const sixLink = await item("6");
    expect(sixLink.history.map((row) => [row.hour, row.listingCount, row.likelySales])).toEqual([
        [hour - 3600, 2, 3],
        [hour, 2, 1],
    ]);
    // History merges into divines: asks of 320 to 400 chaos at 80 chaos per divine.
    expect(sixLink.history[1]!.merged).toMatchObject({ count: 2, min: 4, max: 5 });
    expect(sixLink.history[1]).not.toHaveProperty("links");
    expect((await item("0")).history.map((row) => row.listingCount)).toEqual([8]);
});

it("lists gem markets under Skill gems by band and filters them by included and excluded bands", async () => {
    const gem = (
        itemKey: string,
        signatureValue: string,
        overrides: Partial<TStashUniqueHourlyI> = {},
    ) =>
        observation({
            league: "Gems",
            itemKey,
            name: "",
            baseType: itemKey,
            frameType: 4,
            signatureKind: "gem",
            signatureValue,
            ...overrides,
        });
    await insertMarket([
        gem("Fireball", "Level 20 (max) · Quality 20%", { listingCount: 5 }),
        gem("Fireball", "Level 21 · Quality 20%", { corrupted: true, listingCount: 2 }),
        gem("Fireball", "Level 21 · Quality 20% · Twice corrupted", { corrupted: true }),
        gem("Fireball", "Level 1–19 · Quality 0–19%", { listingCount: 9 }),
        gem("Empower Support", "Level 3 (max) · Quality 20%", { listingCount: 4 }),
        // An exceptional gem corrupted to level 4, apart from an awakened exceptional gem's max level 4.
        gem("Greater Multistrike Support", "Level 4 · Quality 20%", { corrupted: true }),
        gem("Awakened Empower Support", "Level 4 (max) · Quality 20%"),
        // A transfigured gem whose base type the catalog may not know.
        gem("Fireball of Fragmentation", "Level 20 (max) · Quality 20%", {
            baseType: "Fireball of Fragmentation",
            listingCount: 3,
        }),
        observation({ league: "Gems", itemKey: "Kaom's Heart", name: "Kaom's Heart" }),
    ]);
    const list = async (filters: Record<string, string>) =>
        (
            await marketData(
                db as unknown as TDatabase,
                marketFiltersSchema.parse({ league: "Gems", order: "name-asc", ...filters }),
                "list",
            )
        ).rows.map((row) => [row.itemKey, row.signatureValue, row.corrupted, row.category]);
    expect(await list({ category: "gems" })).toEqual([
        ["Awakened Empower Support", "Level 4 (max) · Quality 20%", false, "gems"],
        ["Empower Support", "Level 3 (max) · Quality 20%", false, "gems"],
        ["Fireball", "Level 1–19 · Quality 0–19%", false, "gems"],
        ["Fireball", "Level 20 (max) · Quality 20%", false, "gems"],
        ["Fireball", "Level 21 · Quality 20%", true, "gems"],
        ["Fireball", "Level 21 · Quality 20% · Twice corrupted", true, "gems"],
        ["Fireball of Fragmentation", "Level 20 (max) · Quality 20%", false, "gems"],
        ["Greater Multistrike Support", "Level 4 · Quality 20%", true, "gems"],
    ]);
    expect(await list({ category: "other" })).toEqual([]);
    expect(await list({ category: "gems", gemCorruption: "twice" })).toEqual([
        ["Fireball", "Level 21 · Quality 20% · Twice corrupted", true, "gems"],
    ]);
    expect(await list({ category: "gems", gemCorruption: "once" })).toEqual([
        ["Fireball", "Level 21 · Quality 20%", true, "gems"],
        ["Greater Multistrike Support", "Level 4 · Quality 20%", true, "gems"],
    ]);
    expect(
        (await list({ category: "gems", gemLevel: "21", gemCorruption: "-once" })).map(String),
    ).toEqual(["Fireball,Level 21 · Quality 20% · Twice corrupted,true,gems"]);
    expect(
        (await list({ category: "gems", gemLevel: "20", gemQuality: "20" })).map(String),
    ).toEqual([
        "Awakened Empower Support,Level 4 (max) · Quality 20%,false,gems",
        "Empower Support,Level 3 (max) · Quality 20%,false,gems",
        "Fireball,Level 20 (max) · Quality 20%,false,gems",
        "Fireball of Fragmentation,Level 20 (max) · Quality 20%,false,gems",
    ]);
    expect((await list({ category: "gems", gemLevel: "21" })).map(([key]) => key)).toEqual([
        "Fireball",
        "Fireball",
        "Greater Multistrike Support",
    ]);
    expect(
        await list({ category: "gems", gemLevel: "-21", gemQuality: "-20", gemCorruption: "none" }),
    ).toEqual([["Fireball", "Level 1–19 · Quality 0–19%", false, "gems"]]);
    expect(await list({ category: "gems", gemLevel: "-1-19,-20,-21" })).toEqual([]);
});

it("lists map markets under Maps by variant and filters them by included and excluded bands", async () => {
    const map = (
        itemKey: string,
        signatureValue: string,
        overrides: Partial<TStashUniqueHourlyI> = {},
    ) =>
        observation({
            league: "Maps",
            itemKey,
            name: "",
            baseType: itemKey,
            frameType: 2,
            signatureKind: "map",
            signatureValue,
            ...overrides,
        });
    await insertMarket([
        map("Map (Tier 16)", "8 mods · Atlas Drops 100–119% · Delirium 0%", { corrupted: true }),
        map("Map (Tier 16)", "8 mods · Atlas Drops 120%+ · Delirium 40%", { corrupted: true }),
        map("Map (Tier 16)", "1–6 mods · Atlas Drops 60–79% · Delirium 0%"),
        map("Map (Tier 16)", "Unidentified · Delirium 0%", { identified: false }),
        map("Nightmare Map", "1–6 mods · Atlas Drops 80–99% · Delirium 20%"),
        map("Map (Tier 14)", "8 mods · Delirium 0%", { corrupted: true }),
        map("Map (Tier 14)", "1–6 mods · Delirium 0% · Elder Guardian"),
        map("Map (Tier 14)", "1–6 mods · Delirium 0% · Memory"),
        map("Map (Tier 14)", "1–6 mods · Delirium 0% · Memory · Citadel"),
        map("Map (Tier 13)", "1–6 mods · Delirium 0% · Mirage"),
        map("Map (Tier 13)", "1–6 mods · Delirium 0% · Mirage · Apex Sentinel · Citadel"),
        map("Map (Tier 13)", "1–6 mods · Delirium 0% · Viridian Wildwood · Elder"),
        observation({ league: "Maps", itemKey: "Kaom's Heart", name: "Kaom's Heart" }),
    ]);
    const list = async (filters: Record<string, string>) =>
        (
            await marketData(
                db as unknown as TDatabase,
                marketFiltersSchema.parse({ league: "Maps", order: "name-asc", ...filters }),
                "list",
            )
        ).rows.map((row) => [row.itemKey, row.signatureValue, row.category].join(" | "));
    expect(await list({ category: "maps" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage | maps",
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage · Apex Sentinel · Citadel | maps",
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Viridian Wildwood · Elder | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Elder Guardian | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory · Citadel | maps",
        "Map (Tier 14) | 8 mods · Delirium 0% | maps",
        "Map (Tier 16) | Unidentified · Delirium 0% | maps",
        "Map (Tier 16) | 1–6 mods · Atlas Drops 60–79% · Delirium 0% | maps",
        "Map (Tier 16) | 8 mods · Atlas Drops 100–119% · Delirium 0% | maps",
        "Map (Tier 16) | 8 mods · Atlas Drops 120%+ · Delirium 40% | maps",
        "Nightmare Map | 1–6 mods · Atlas Drops 80–99% · Delirium 20% | maps",
    ]);
    expect(await list({ category: "fragments" })).toEqual([]);
    expect(await list({ category: "maps", mapMods: "8", mapAtlasDrops: "-100-119" })).toEqual([
        "Map (Tier 16) | 8 mods · Atlas Drops 120%+ · Delirium 40% | maps",
    ]);
    expect(await list({ category: "maps", mapDelirium: "-0" })).toEqual([
        "Map (Tier 16) | 8 mods · Atlas Drops 120%+ · Delirium 40% | maps",
        "Nightmare Map | 1–6 mods · Atlas Drops 80–99% · Delirium 20% | maps",
    ]);
    expect(await list({ category: "maps", mapMods: "8", corruption: "true" })).toEqual([
        "Map (Tier 14) | 8 mods · Delirium 0% | maps",
        "Map (Tier 16) | 8 mods · Atlas Drops 100–119% · Delirium 0% | maps",
        "Map (Tier 16) | 8 mods · Atlas Drops 120%+ · Delirium 40% | maps",
    ]);
    expect(await list({ category: "maps", identification: "false" })).toEqual([
        "Map (Tier 16) | Unidentified · Delirium 0% | maps",
    ]);
    expect(await list({ category: "maps", mapInfluence: "elder-guardian,memory" })).toEqual([
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Elder Guardian | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory · Citadel | maps",
    ]);
    expect(await list({ category: "maps", mapInfluence: "citadel" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage · Apex Sentinel · Citadel | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory · Citadel | maps",
    ]);
    expect(await list({ category: "maps", mapInfluence: "memory,-citadel" })).toEqual([
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Memory | maps",
    ]);
    expect(await list({ category: "maps", mapInfluence: "elder" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Viridian Wildwood · Elder | maps",
    ]);
    expect(
        await list({ category: "maps", mapInfluence: "-none,-memory,-citadel", mapDelirium: "0" }),
    ).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Viridian Wildwood · Elder | maps",
        "Map (Tier 14) | 1–6 mods · Delirium 0% · Elder Guardian | maps",
    ]);
    expect(await list({ category: "maps", mapMods: "1-6", mapInfluence: "none" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage | maps",
        "Map (Tier 16) | 1–6 mods · Atlas Drops 60–79% · Delirium 0% | maps",
        "Nightmare Map | 1–6 mods · Atlas Drops 80–99% · Delirium 20% | maps",
    ]);
    expect(await list({ category: "maps", mapContent: "mirage" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage | maps",
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage · Apex Sentinel · Citadel | maps",
    ]);
    expect(await list({ category: "maps", mapContent: "mirage,-apex-sentinel" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage | maps",
    ]);
    expect(await list({ category: "maps", mapContent: "-none", mapInfluence: "citadel" })).toEqual([
        "Map (Tier 13) | 1–6 mods · Delirium 0% · Mirage · Apex Sentinel · Citadel | maps",
    ]);
    expect(
        await list({ category: "maps", mapContent: "none", mapMods: "8", mapAtlasDrops: "120" }),
    ).toEqual(["Map (Tier 16) | 8 mods · Atlas Drops 120%+ · Delirium 40% | maps"]);
});

it("lists only transfigured or Vaal gems, or only other gems, with their filters", async () => {
    const gem = (itemKey: string, baseType: string, overrides: Partial<TStashUniqueHourlyI> = {}) =>
        observation({
            league: "Transfigured",
            itemKey,
            name: "",
            baseType,
            frameType: 4,
            signatureKind: "gem",
            signatureValue: "Level 20 (max) · Quality 20%",
            ...overrides,
        });
    await insertMarket([
        gem("Kinetic Bolt", "Kinetic Bolt"),
        gem("Kinetic Bolt of Fragmentation", "Kinetic Bolt"),
        gem("Vaal Arc", "Vaal Arc", { corrupted: true }),
        gem("Vaal Arc (Arc of Surging)", "Vaal Arc", { corrupted: true }),
        // Named Vaal, but not a Vaal gem.
        gem("Vaal Sacrifice Support", "Vaal Sacrifice Support"),
        observation({ league: "Transfigured", itemKey: "Kaom's Heart", name: "Kaom's Heart" }),
    ]);
    const keys = async (filters: Record<string, string>, category = "gems") =>
        (
            await marketData(
                db as unknown as TDatabase,
                marketFiltersSchema.parse({
                    league: "Transfigured",
                    order: "name-asc",
                    category,
                    ...filters,
                }),
                "list",
            )
        ).rows.map((row) => row.itemKey);
    expect(await keys({})).toEqual([
        "Kinetic Bolt",
        "Kinetic Bolt of Fragmentation",
        "Vaal Arc",
        "Vaal Arc (Arc of Surging)",
        "Vaal Sacrifice Support",
    ]);
    expect(await keys({ gemTransfigured: "true" })).toEqual([
        "Kinetic Bolt of Fragmentation",
        "Vaal Arc (Arc of Surging)",
    ]);
    expect(await keys({ gemTransfigured: "false" })).toEqual([
        "Kinetic Bolt",
        "Vaal Arc",
        "Vaal Sacrifice Support",
    ]);
    expect(await keys({ gemVaal: "true" })).toEqual(["Vaal Arc", "Vaal Arc (Arc of Surging)"]);
    expect(await keys({ gemVaal: "false", gemTransfigured: "false" })).toEqual([
        "Kinetic Bolt",
        "Vaal Sacrifice Support",
    ]);
    // Either state lists only gems.
    expect(await keys({ gemVaal: "true" }, "all")).toEqual([
        "Vaal Arc",
        "Vaal Arc (Arc of Surging)",
    ]);
});

it("lists a unique's markets in both identification states as variants of each other", async () => {
    const icon = "2DItems/Jewels/ElderJewel";
    const eye = (overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league: "Identification",
            itemKey: "Watcher's Eye",
            name: "Watcher's Eye",
            iconAsset: icon,
            baseType: "Prismatic Jewel",
            ...overrides,
        });
    await insertMarket([
        eye({ signatureKind: "watchers-eye", signatureValue: "", likelySales: 3 }),
        eye({ signatureKind: "watchers-eye", signatureValue: "2 mods: Haste", likelySales: 3 }),
        eye({ itemKey: `unid:${icon}`, identified: false, likelySales: 2 }),
        eye({ itemKey: `unid:${icon}`, identified: false, corrupted: true, likelySales: 1 }),
        // A unique sharing the art shares the unidentified market, which is named after another.
        eye({ itemKey: "Replica Eye", name: "Replica Eye" }),
        eye({ itemKey: "unid:2DItems/Jewels/Other", name: "Other", identified: false }),
    ]);
    const variants = async (item: string) =>
        (
            await getMarketData(
                db as unknown as TDatabase,
                marketFiltersSchema.parse({ league: "Identification", item }),
                "history",
            )
        ).variants.map((row) => [row.itemKey, row.name, row.identified, row.corrupted]);
    const both = [
        ["Watcher's Eye", "Watcher's Eye", true, false],
        [`unid:${icon}`, "Watcher's Eye", false, false],
        [`unid:${icon}`, "Watcher's Eye", false, true],
    ];
    expect(await variants("Watcher's Eye")).toEqual(both);
    expect(await variants(`unid:${icon}`)).toEqual(both);
    expect(await variants("Replica Eye")).toEqual([["Replica Eye", "Replica Eye", true, false]]);
});

it("lists every variant of an item with more than a hundred", async () => {
    const chaos = (count: number, median: number) => ({
        chaos: { count, min: median, median, max: median },
    });
    const flesh = (signatureValue: string, overrides: Partial<TStashUniqueHourlyI> = {}) =>
        observation({
            league: "Many Variants",
            itemKey: "Forbidden Flesh",
            name: "Forbidden Flesh",
            baseType: "Cobalt Jewel",
            corrupted: true,
            signatureKind: "forbidden-jewel",
            signatureValue,
            ...overrides,
        });
    const notables = Array.from({ length: 120 }, (_, index) => `Notable ${index + 100}`);
    await insertMarket([
        flesh("Best Seller", { likelySales: 3 }),
        ...notables.map((notable) => flesh(notable)),
        flesh("Zealot", { links: 6, listingCount: 2, prices: chaos(2, 50) }),
        // Unlisted in the latest hour, so the merged market is priced from its 6L copies.
        flesh("Zealot", { links: 0, hour: hour - 3600, prices: chaos(1, 10) }),
    ]);
    const { variants } = await getMarketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({
            league: "Many Variants",
            item: "Forbidden Flesh",
            corrupted: "true",
            kind: "forbidden-jewel",
            value: "Notable 219",
        }),
        "history",
    );
    expect(variants.map((row) => [row.signatureValue, row.links, row.periodSales])).toEqual([
        ["Best Seller", null, 3],
        ...notables.map((notable) => [notable, null, 0]),
        ["Zealot", null, 0],
        ["Zealot", 0, 0],
        ["Zealot", 6, 0],
    ]);
    expect(
        variants
            .filter((row) => row.signatureValue === "Zealot")
            .map((row) => [row.links, row.latestHour, row.listingCount, row.prices]),
    ).toEqual([
        [null, hour, 2, chaos(2, 50)],
        [0, hour - 3600, 1, chaos(1, 10)],
        [6, hour, 2, chaos(2, 50)],
    ]);
});

it("prices two thousand map variants at their own latest hours with one indexed join", async () => {
    const item = "Map (Tier 16)";
    const league = "Map Variants";
    const map = (index: number, at: number, listingCount: number) =>
        observation({
            league,
            hour: at,
            itemKey: item,
            frameType: 1,
            signatureKind: "map",
            signatureValue: `Band ${index}`,
            listingCount,
            likelySales: 1,
        });
    for (let start = 0; start < 2000; start += 200) {
        await insertMarket(
            Array.from({ length: 200 }, (_, offset) => {
                const index = start + offset;
                return [
                    map(index, hour - 7200, 1),
                    map(index, hour - (index % 2) * 3600, index + 2),
                ];
            }).flat(),
        );
    }
    statements.length = 0;
    const { variants } = await getMarketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league, item, kind: "map", value: "Band 1" }),
        "history",
    );
    expect(variants).toHaveLength(2000);
    expect(
        variants.every((variant) => {
            const index = Number(variant.signatureValue.slice("Band ".length));
            return (
                variant.latestHour === hour - (index % 2) * 3600 &&
                variant.listingCount === index + 2 &&
                variant.periodSales === 2
            );
        }),
    ).toBe(true);
    const query = statements.find((entry) => entry.sql.includes("variant_period"))!;
    expect(query.params.length).toBeLessThan(25);
    const [plan] = await connection.query<RowDataPacket[]>(`EXPLAIN ${query.sql}`, query.params);
    expect(plan).toContainEqual(
        expect.objectContaining({ table: marketHours, type: "eq_ref", key: "PRIMARY" }),
    );
});

it("lists Forbidden jewels in their own category, apart from other jewels", async () => {
    const jewel = (
        itemKey: string,
        baseType: string,
        overrides: Partial<TStashUniqueHourlyI> = {},
    ) => observation({ league: "Forbidden", itemKey, name: itemKey, baseType, ...overrides });
    const notable = { signatureKind: "forbidden-jewel", signatureValue: "Pious Path" };
    await insertMarket([
        jewel("Forbidden Flame", "Crimson Jewel", notable),
        jewel("Forbidden Flesh", "Cobalt Jewel", notable),
        jewel("Forbidden Flesh", "Cobalt Jewel", { ...notable, corrupted: true }),
        jewel("Watcher's Eye", "Prismatic Jewel"),
        jewel("Unnamed", "Cobalt Jewel", { name: null }),
    ]);
    const list = async (category: string) =>
        (
            await marketData(
                db as unknown as TDatabase,
                marketFiltersSchema.parse({ league: "Forbidden", category }),
                "list",
            )
        ).rows.map((row) => [row.itemKey, row.corrupted, row.category]);
    // Any corruption unless asked: every listed Forbidden jewel is corrupted.
    expect(await list("forbidden")).toEqual([
        ["Forbidden Flame", false, "forbidden"],
        ["Forbidden Flesh", false, "forbidden"],
        ["Forbidden Flesh", true, "forbidden"],
    ]);
    expect(await list("jewels")).toEqual([
        ["Unnamed", false, "jewels"],
        ["Watcher's Eye", false, "jewels"],
    ]);
});

it("lists every Chronicle of Atzoatl market as Temples variants, apart from encounter items", async () => {
    const league = "Temples";
    const chronicle = (signatureKind: string, signatureValue: string, likelySales = 0) =>
        observation({
            league,
            itemKey: "Chronicle of Atzoatl",
            baseType: "Chronicle of Atzoatl",
            signatureKind,
            signatureValue,
            likelySales,
        });
    // More markets than a list page holds, so a paged list could not show them all.
    const rooms = Array.from({ length: 60 }, (_, index) => `Room ${index} (Tier 1)`);
    await insertMarket([
        chronicle("temple", "Locus of Corruption", 2),
        chronicle("temple-room", "Apex of Atzoatl · Area level 83", 3),
        ...rooms.map((room) => chronicle("temple-room", room)),
        observation({ league, itemKey: "Inscribed Ultimatum", baseType: "Inscribed Ultimatum" }),
    ]);
    const data = (category: string) =>
        marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league, category }),
            "list",
        );
    const temples = await data("temples");
    expect(temples.rows).toEqual([]);
    expect(temples.hasMore).toBe(false);
    expect(temples.variants).toHaveLength(62);
    expect(
        temples.variants.slice(0, 2).map((row) => [row.signatureValue, row.periodSales]),
    ).toEqual([
        ["Apex of Atzoatl · Area level 83", 3],
        ["Locus of Corruption", 2],
    ]);
    const encounters = await data("encounters");
    expect(encounters.rows.map((row) => row.itemKey)).toEqual(["Inscribed Ultimatum"]);
    expect(encounters.variants).toEqual([]);
});

it("lists a mod pool unique once and values its mods on the item page", async () => {
    const haste = "Haste: #% increased Movement Speed";
    const precision = "Precision: #% increased Critical Strike Chance";
    const discipline = "Discipline: #% faster start of Energy Shield Recharge";
    const chaos = (median: number) => ({ chaos: { count: 1, min: median, median, max: median } });
    const eye = (overrides: Partial<TStashUniqueHourlyI> = {}) =>
        observation({
            league: "Mods",
            itemKey: "Watcher's Eye",
            name: "Watcher's Eye",
            baseType: "Prismatic Jewel",
            signatureKind: "watchers-eye",
            signatureValue: "",
            signatureData: { kind: "watchers-eye" },
            ...overrides,
        });
    const mod = (name: string, modCount: number, overrides: Partial<TStashUniqueHourlyI> = {}) =>
        eye({
            signatureValue: `${modCount} mods: ${name}`,
            signatureData: { kind: "watchers-eye", mod: name, modCount },
            ...overrides,
        });
    await insertMarket([
        eye({ listingCount: 3, prices: chaos(20) }),
        eye({ hour: hour - 3600, listingCount: 1, likelySales: 2, salesPrices: chaos(55) }),
        eye({ corrupted: true, prices: chaos(2) }),
        mod(haste, 2, { listingCount: 2, prices: chaos(20) }),
        mod(precision, 2, { prices: chaos(30) }),
        mod(discipline, 3, { prices: chaos(50) }),
        mod(discipline, 3, {
            hour: hour - 3600,
            listingCount: 0,
            likelySales: 2,
            salesPrices: chaos(55),
        }),
        mod(haste, 3, { prices: chaos(50) }),
        // Earlier listings without sales are not current asks.
        mod(precision, 3, { hour: hour - 3600, prices: chaos(1) }),
        mod(haste, 2, { corrupted: true, prices: chaos(2) }),
    ]);

    // The category list shows the item once per corruption state, not its per-mod markets.
    const list = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Mods", currency: "chaos" }),
        "list",
    );
    expect(
        list.rows.map((row) => [
            row.corrupted,
            row.signatureKind,
            row.signatureValue,
            row.listingCount,
            row.periodSales,
        ]),
    ).toEqual([
        [false, "watchers-eye", "", 3, 2],
        [true, "watchers-eye", "", 1, 0],
    ]);
    // The daily rollup holds only the item market, which counts each listing once.
    const rolled = await db
        .select({ day: tStashMarketDaily.poe1.day, value: tStashMarketDaily.poe1.signatureValue })
        .from(tStashMarketDaily.poe1)
        .where(eq(tStashMarketDaily.poe1.league, "Mods"));
    expect(rolled).toHaveLength(2);
    expect(rolled.every((row) => row.value === "")).toBe(true);

    const filters = marketFiltersSchema.parse({
        league: "Mods",
        item: "Watcher's Eye",
        kind: "watchers-eye",
        currency: "chaos",
    });
    const result = await marketData(db as unknown as TDatabase, filters, "history");
    expect(
        result.variants.map((row) => [row.corrupted, row.signatureValue, row.periodSales]),
    ).toEqual([
        [false, "", 2],
        [true, "", 0],
    ]);
    expect(
        result.history.map((row) => [
            row.hour,
            row.signatureValue,
            row.listingCount,
            row.likelySales,
        ]),
    ).toEqual([
        [hour - 3600, "", 1, 2],
        [hour, "", 3, 0],
    ]);
    expect(
        result.modValues?.map((row) => [
            row.mod,
            row.modCount,
            row.listings,
            row.cheapest,
            row.sales,
            row.saleMedian,
        ]),
    ).toEqual([
        [discipline, 3, 1, 50, 2, 55],
        [haste, 3, 1, 50, 0, null],
        [precision, 2, 1, 30, 0, null],
        [haste, 2, 2, 20, 0, null],
    ]);

    // A mod's page keeps its own history and still values every mod.
    const single = await marketData(
        db as unknown as TDatabase,
        { ...filters, value: `3 mods: ${discipline}` },
        "history",
    );
    expect(single.history.map((row) => [row.hour, row.listingCount])).toEqual([
        [hour - 3600, 0],
        [hour, 1],
    ]);
    expect(single.modValues).toHaveLength(4);

    // An exchange hour can arrive before its stash hour; the item's latest listings still count.
    vi.setSystemTime((hour + 7200) * 1000);
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            realm: "pc",
            league: "Mods",
            marketId: "chaos|divine",
            hour: hour + 3600,
            volumeTraded: { chaos: 1 },
        },
    ]);
    const ahead = await marketData(db as unknown as TDatabase, filters, "history");
    vi.setSystemTime((hour + 3600) * 1000);
    expect(Number(ahead.season?.latestHour)).toBe(hour + 3600);
    expect(ahead.modValues).toEqual(result.modValues);

    const other = await marketData(
        db as unknown as TDatabase,
        { ...filters, kind: "", value: "" },
        "history",
    );
    expect(other.modValues).toBeNull();
});

it("keeps stable sales ordering and page boundaries when fetching full records", async () => {
    const observations = Array.from({ length: 65 }, (_, index) =>
        observation({
            league: "Paging",
            itemKey: `Item ${String(index).padStart(2, "0")}`,
            likelySales: index % 3,
        }),
    );
    await insertMarket(observations);
    const expected = [...observations].sort(
        (a, b) =>
            Number(b.likelySales) - Number(a.likelySales) || a.itemKey.localeCompare(b.itemKey),
    );
    const filters = marketFiltersSchema.parse({ league: "Paging" });
    const first = await marketData(db as unknown as TDatabase, filters);
    const second = await marketData(db as unknown as TDatabase, { ...filters, page: 2 });
    expect(first.rows.map((row) => row.itemKey)).toEqual(
        expected.slice(0, 50).map((row) => row.itemKey),
    );
    expect(second.rows.map((row) => row.itemKey)).toEqual(
        expected.slice(50).map((row) => row.itemKey),
    );
    expect(first.hasMore).toBe(true);
    expect(second.hasMore).toBe(false);
});

it("filters categories and variant state before pagination and searches base types", async () => {
    await insertMarket([
        ...Array.from({ length: 60 }, (_, index) =>
            observation({ league: "Categories", itemKey: `Belt ${index}`, likelySales: 100 }),
        ),
        observation({
            league: "Categories",
            itemKey: "Abberath's Hooves",
            name: "Abberath's Hooves",
            baseType: "Goathide Boots",
        }),
        observation({
            league: "Categories",
            itemKey: "Unidentified boots",
            baseType: "Goathide Boots",
            identified: false,
        }),
        observation({
            league: "Categories",
            itemKey: "Corrupted boots",
            baseType: "Goathide Boots",
            corrupted: true,
        }),
        observation({ league: "Categories", itemKey: "Unknown", baseType: "Future base" }),
    ]);
    const filters = marketFiltersSchema.parse({
        league: "Categories",
        category: "armour",
        identification: "true",
        corruption: "false",
        q: "Goathide",
    });
    const result = await marketData(db as unknown as TDatabase, filters);
    expect(result.rows.map((row) => [row.itemKey, row.category])).toEqual([
        ["Abberath's Hooves", "armour"],
    ]);
    expect(result.hasMore).toBe(false);
    const corruption = async (input: Record<string, string>) => {
        const { filters, rows } = await marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league: "Categories", q: "Goathide", ...input }),
        );
        return [filters.corruption, rows.map((row) => row.itemKey).sort()];
    };
    const uncorrupted = ["Abberath's Hooves", "Unidentified boots"];
    const every = ["Abberath's Hooves", "Corrupted boots", "Unidentified boots"];
    expect(await corruption({ category: "armour" })).toEqual(["false", uncorrupted]);
    expect(await corruption({ category: "armour", corruption: "all" })).toEqual(["all", every]);
    expect(await corruption({ category: "all" })).toEqual(["all", every]);
    const other = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Categories", category: "other" }),
    );
    expect(other.rows.map((row) => row.itemKey)).toEqual(["Unknown"]);
});

it("sorts the latest asking price in the selected currency across page boundaries, with missing prices last", async () => {
    await insertMarket([
        ...Array.from({ length: 55 }, (_, index) =>
            observation({
                league: "Prices",
                itemKey: `Item ${String(index).padStart(2, "0")}`,
                prices: { divine: { count: 1, min: index + 1, median: index + 1, max: index + 1 } },
            }),
        ),
        observation({
            league: "Prices",
            itemKey: "Item 00",
            hour: hour - 3600,
            prices: { divine: { count: 1, min: 999, median: 999, max: 999 } },
        }),
        observation({
            league: "Prices",
            itemKey: "Fraction",
            prices: { divine: { count: 1, min: 0.0002, median: 0.0002, max: 0.0002 } },
        }),
        observation({
            league: "Prices",
            itemKey: "Chaos only",
            prices: { chaos: { count: 1, min: 1, median: 1, max: 1 } },
        }),
        observation({ league: "Prices", itemKey: "Unpriced" }),
    ]);
    const filters = marketFiltersSchema.parse({ league: "Prices", order: "price-asc" });
    const first = await marketData(db as unknown as TDatabase, filters);
    const second = await marketData(db as unknown as TDatabase, { ...filters, page: 2 });
    expect(first.rows[0]?.itemKey).toBe("Fraction");
    expect(first.rows[1]?.prices?.divine?.median).toBe(1);
    expect(first.rows.at(-1)?.itemKey).toBe("Item 48");
    expect(second.rows.map((row) => row.itemKey)).toEqual([
        "Item 49",
        "Item 50",
        "Item 51",
        "Item 52",
        "Item 53",
        "Item 54",
        "Chaos only",
        "Unpriced",
    ]);
    const descending = await marketData(db as unknown as TDatabase, {
        ...filters,
        order: "price-desc",
    });
    expect(descending.rows[0]?.itemKey).toBe("Item 54");
    const chaos = await marketData(db as unknown as TDatabase, {
        ...filters,
        currency: "chaos",
    });
    expect(chaos.rows[0]?.itemKey).toBe("Chaos only");
});

describe("prices locked when a stash hour is written", () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const rate = (league: string, at: number, chaosPerDivine: number) => ({
        realm: "pc",
        league,
        marketId: `${divineId}|${chaosId}`,
        hour: at,
        volumeTraded: { [divineId]: 1, [chaosId]: chaosPerDivine },
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    const summary = (median: number, count: number) => ({
        count,
        min: median,
        median,
        max: median,
    });
    const read = (league: string, overrides: Record<string, unknown> = {}) =>
        getMarketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league, order: "price-desc", ...overrides }),
            "list",
        );
    const names = async (league: string, overrides?: Record<string, unknown>) =>
        (await read(league, overrides)).rows.map((row) => row.itemKey);
    const ingest = (rows: TStashUniqueHourlyI[]) =>
        upsertStashUniqueHourly(db as unknown as TDatabase, rows);

    it("ranks a market by the most listed currency, not its few listings in the selected one", async () => {
        const league = "Locked";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 355)]);
        await ingest([
            // Mostly chaos, with one 6-link at 90 divine that outweighed its few divine listings.
            observation({
                league,
                itemKey: "Soulwrest",
                prices: { chaos: summary(17.5, 12), divine: summary(7.5, 2) },
            }),
            observation({
                league,
                itemKey: "Soulwrest",
                links: 5,
                prices: { divine: summary(2, 1) },
            }),
            observation({
                league,
                itemKey: "Soulwrest",
                links: 6,
                prices: { chaos: summary(300, 1), divine: summary(90, 1) },
            }),
            observation({ league, itemKey: "Kingmaker", prices: { divine: summary(20, 11) } }),
            observation({ league, itemKey: "Unpriced" }),
        ]);
        expect(await names(league)).toEqual(["Kingmaker", "Soulwrest", "Unpriced"]);
        expect(await names(league, { currency: "chaos" })).toEqual([
            "Kingmaker",
            "Soulwrest",
            "Unpriced",
        ]);
        expect(await names(league, { order: "price-asc" })).toEqual([
            "Soulwrest",
            "Kingmaker",
            "Unpriced",
        ]);
    });

    it("filters by the locked price in the selected currency", async () => {
        const league = "LockedRange";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 200)]);
        await ingest([
            observation({ league, itemKey: "Dear", prices: { divine: summary(10, 5) } }),
            observation({ league, itemKey: "Cheap", prices: { chaos: summary(100, 5) } }),
        ]);
        expect(await names(league, { currency: "divine", priceMin: 1 })).toEqual(["Dear"]);
        expect(await names(league, { currency: "chaos", priceMax: 500 })).toEqual(["Cheap"]);
    });

    it("states locked chaos prices in another selected currency at its latest rate", async () => {
        const league = "LockedOther";
        const exaltedId = "Metadata/Items/Currency/CurrencyAddModToRare";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [
            rate(league, hour, 200),
            {
                ...rate(league, hour, 2),
                marketId: `${exaltedId}|${chaosId}`,
                volumeTraded: { [exaltedId]: 1, [chaosId]: 2 },
            },
        ]);
        await ingest([
            observation({ league, itemKey: "Dear", prices: { chaos: summary(100, 5) } }),
            observation({ league, itemKey: "Cheap", prices: { chaos: summary(10, 5) } }),
        ]);
        expect(await names(league, { currency: "exalted", priceMin: 20 })).toEqual(["Dear"]);
        // A currency without a rate cannot state any price, so no price falls in its range.
        expect(await names(league, { currency: "unrated" })).toEqual(["Cheap", "Dear"]);
        expect(await names(league, { currency: "unrated", priceMin: 1 })).toEqual([]);
    });

    it("ranks closing prices by the selected period and applies signed change bounds before paging", async () => {
        const league = "PriceMovers";
        const add = (itemKey: string, ago: number, price: number) =>
            observation({
                league,
                itemKey,
                hour: hour - ago * 3600,
                prices: { divine: summary(price, 5) },
            });
        await ingest([
            add("Fall", 71, 1),
            add("Fall", 66, 4),
            add("Fall", 2, 1),
            add("Fall", 0, 2),
            add("Rise", 66, 1),
            add("Rise", 2, 4),
            add("Rise", 0, 3),
            add("Unknown", 0, 7),
        ]);
        const filters = { order: "change-asc", currency: "divine" };
        expect(await names(league, filters)).toEqual(["Fall", "Rise", "Unknown"]);
        expect(await names(league, { ...filters, changeMax: -50 })).toEqual(["Fall"]);
        expect(await names(league, { ...filters, changeWindow: "24h", changeMax: 0 })).toEqual([
            "Rise",
        ]);
        expect(await names(league, { ...filters, order: "change-desc" })).toEqual([
            "Rise",
            "Fall",
            "Unknown",
        ]);
        expect((await read(league, filters)).rows[0]!.priceTrend.change3d).toBe(-0.5);
    });

    it("trends each row's locked price in the selected currency over 24 hours and 7 days", async () => {
        const league = "LockedTrend";
        const exaltedId = "Metadata/Items/Currency/CurrencyAddModToRare";
        const rates = (at: number, chaosPerDivine: number, chaosPerExalted: number) => [
            rate(league, at, chaosPerDivine),
            {
                ...rate(league, at, chaosPerExalted),
                marketId: `${exaltedId}|${chaosId}`,
                volumeTraded: { [exaltedId]: 1, [chaosId]: chaosPerExalted },
            },
        ];
        const listed = (at: number, overrides: Partial<TStashUniqueHourlyI> = {}) =>
            observation({
                league,
                hour: at,
                itemKey: "Steady",
                prices: { divine: summary(1, 5) },
                ...overrides,
            });
        const fiveDaysAgo = hour - 5 * 86400;
        for (const [at, chaosPerDivine, chaosPerExalted] of [
            [fiveDaysAgo, 100, 2],
            [hour - 3600, 160, 4],
            [hour, 200, 5],
        ] as const) {
            await upsertStashCurrencyHourly(
                db as unknown as TDatabase,
                rates(at, chaosPerDivine, chaosPerExalted),
            );
            await ingest([
                listed(at),
                // A 6-link copy is the same market; a corrupted one is another.
                listed(at, { links: 6, prices: { divine: summary(1, 1) } }),
                listed(at, { corrupted: true, prices: { divine: summary(50, 5) } }),
            ]);
        }
        const trend = async (currency: string) =>
            (await read(league, { currency })).rows.find((row) => !row.corrupted)!.priceTrend;
        const nulls = (length: number) => Array<null>(length).fill(null);
        statements.length = 0;
        await trend("divine");
        // The page's markets read their hours by index, never every market hour of the league.
        const prices = statements.find(
            ({ sql: query }) => query.includes(uniqueHourly) && query.includes(" is not null"),
        )!;
        const [plan] = await connection.query<RowDataPacket[]>(
            `EXPLAIN ${prices.sql}`,
            prices.params,
        );
        expect(plan.find((row) => row.table === marketHours)?.type).toMatch(/^(eq_ref|ref|range)$/);
        // Steady in divine, so it is flat in divine while divine rose against chaos.
        expect(await trend("divine")).toEqual({
            hourly: [...nulls(22), 1, 1],
            sixHourly: [...nulls(11), 1],
            daily: [null, 1, null, null, null, null, 1],
            change24h: 0,
            change3d: null,
            change7d: 0,
        });
        expect(await trend("chaos")).toEqual({
            hourly: [...nulls(22), 160, 200],
            sixHourly: [...nulls(11), 200],
            daily: [null, 100, null, null, null, null, 200],
            change24h: 0.25,
            change3d: null,
            change7d: 1,
        });
        // Another currency converts each hour's locked chaos price at that hour's rate.
        const exalted = await trend("exalted");
        expect(exalted).toMatchObject({
            hourly: [...nulls(22), 40, 40],
            daily: [null, 50, null, null, null, null, 40],
            change24h: 0,
        });
        expect(exalted.change7d).toBeCloseTo(-0.2, 9);
    });

    it("keeps the rate of the hour it was written, when a later hour's rate differs", async () => {
        const league = "LockedRate";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [
            rate(league, hour - 7200, 100),
        ]);
        await ingest([
            observation({
                league,
                hour: hour - 7200,
                itemKey: "Old",
                prices: { divine: summary(1, 5) },
            }),
        ]);
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 1000)]);
        await ingest([observation({ league, itemKey: "New", prices: { chaos: summary(500, 5) } })]);
        // The old divine was worth 100 chaos when written, not the 1,000 it would be now.
        expect(await names(league, { currency: "chaos" })).toEqual(["New", "Old"]);
    });

    it("re-delivering a past hour does not replace a newer hour's price", async () => {
        const league = "LockedHour";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 200)]);
        const row = (at: number, median: number) =>
            observation({
                league,
                hour: at,
                itemKey: "Example",
                prices: { chaos: summary(median, 5) },
            });
        await ingest([row(hour - 3600, 10)]);
        await ingest([
            row(hour, 50),
            observation({ league, itemKey: "Middle", prices: { chaos: summary(30, 5) } }),
        ]);
        await ingest([row(hour - 3600, 10)]);
        expect(await names(league, { currency: "chaos" })).toEqual(["Example", "Middle"]);
    });

    it("a re-delivered hour with only removals leaves the price, and other tabs do not affect it", async () => {
        const league = "LockedTabs";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 200)]);
        await ingest([
            observation({
                league,
                itemKey: "Split",
                tab: "merchant",
                prices: { chaos: summary(10, 5) },
            }),
            observation({
                league,
                itemKey: "Split",
                tab: "other",
                prices: { chaos: summary(90, 15) },
            }),
            observation({
                league,
                itemKey: "Steady",
                tab: "merchant",
                prices: { chaos: summary(50, 5) },
            }),
        ]);
        expect(await names(league, { currency: "chaos" })).toEqual(["Steady", "Split"]);
        await ingest([
            observation({
                league,
                itemKey: "Steady",
                tab: "merchant",
                hour: hour + 3600,
                listingCount: 0,
                removedCount: 1,
            }),
        ]);
        expect(await names(league, { currency: "chaos" })).toEqual(["Steady", "Split"]);
    });

    it("prices the merged yellow beast market as ingest writes it", async () => {
        const league = "LockedBeasts";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 200)]);
        await ingest([
            observation({
                league,
                name: null,
                itemKey: "Cave Beast",
                baseType: "Cave Beast",
                frameType: 2,
                signatureKind: "beast",
                prices: { divine: summary(2, 5) },
            }),
        ]);
        const hourly = tStashUniqueHourly.poe1;
        const rows = await db
            .select()
            .from(hourly)
            .where(and(eq(hourly.league, league), eq(hourly.itemKey, yellowBeastMarket)));
        expect(rows.map((row) => [row.priceDivine, row.priceChaos])).toEqual([[2, 400]]);
    });

    it("keeps a locked price when its hour is re-delivered, until its listings change", async () => {
        const league = "LockedRedelivery";
        const hourly = tStashUniqueHourly.poe1;
        const stored = async () => {
            const [row] = await db.select().from(hourly).where(eq(hourly.league, league));
            return row?.priceChaos;
        };
        const row = (median: number, overrides: Partial<TStashUniqueHourlyI> = {}) =>
            observation({
                league,
                itemKey: "Example",
                prices: { divine: summary(median, 5) },
                ...overrides,
            });
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 100)]);
        await ingest([row(2)]);
        expect(await stored()).toBe(200);
        // A repaired exchange hour does not move a price already locked, even when re-delivered.
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 900)]);
        await ingest([row(2, { likelySales: 1, removedCount: 1 })]);
        expect(await stored()).toBe(200);
        // Changed listings are a new price, at the rates stored by then.
        await ingest([row(3)]);
        expect(await stored()).toBe(2700);
    });

    it("re-delivering a priced hour reads no rates", async () => {
        const league = "LockedNoRead";
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [rate(league, hour, 100)]);
        const row = observation({
            league,
            itemKey: "Example",
            prices: { divine: summary(2, 5) },
        });
        await ingest([row]);
        statements.length = 0;
        await ingest([row]);
        expect(
            statements.filter(({ sql: query }) =>
                query.includes(getTableName(tStashCurrencyHourly.poe1)),
            ),
        ).toEqual([]);
    });

    it("prices stored hours in the trend's window again when relocked", async () => {
        const league = "Relocked";
        const tenDaysAgo = hour - 10 * 86400;
        await upsertStashCurrencyHourly(db as unknown as TDatabase, [
            rate(league, tenDaysAgo, 200),
            rate(league, hour, 200),
        ]);
        // Three divine asks beside one 1 chaos bait.
        const bait = { divine: summary(2, 3), chaos: summary(1, 1) };
        await ingest([
            observation({ league, itemKey: "Bait", hour: tenDaysAgo, prices: bait }),
            observation({ league, itemKey: "Bait", prices: bait }),
        ]);
        const hourly = tStashUniqueHourly.poe1;
        const locked = async () =>
            (
                await db.select().from(hourly).where(eq(hourly.league, league)).orderBy(hourly.hour)
            ).map((row) => [row.hour, row.priceChaos, row.priceDivine]);
        expect(await locked()).toEqual([
            [tenDaysAgo, 400, 2],
            [hour, 400, 2],
        ]);
        // Prices locked under an earlier definition, such as the bait's own ask.
        const markets = await db
            .select({ id: tStashMarket.poe1.id })
            .from(tStashMarket.poe1)
            .where(eq(tStashMarket.poe1.league, league));
        await db
            .update(tStashMarketHour.poe1)
            .set({ priceChaos: 1, priceDivine: 0.005 })
            .where(
                inArray(
                    tStashMarketHour.poe1.marketId,
                    markets.map((market) => market.id),
                ),
            );
        await relockStashMarketPrices(db as unknown as TDatabase, { game: "poe1", league });
        // The newest hour is priced again; an hour before the trend's window keeps its price.
        expect(await locked()).toEqual([
            [tenDaysAgo, 1, 0.005],
            [hour, 400, 2],
        ]);
    });
});

it("filters and orders by table column ranges before pagination", async () => {
    await insertMarket([
        ...Array.from({ length: 60 }, (_, index) => {
            const itemKey = `Item ${String(index).padStart(2, "0")}`;
            return [
                observation({
                    league: "Ranges",
                    itemKey,
                    listingCount: index + 1,
                    uniqueSellers: 60 - index,
                    likelySales: index % 5,
                    prices: { divine: { count: 1, min: index, median: index, max: index } },
                }),
                observation({
                    league: "Ranges",
                    itemKey,
                    hour: hour - 3600,
                    listingCount: 999,
                    uniqueSellers: 999,
                    likelySales: 1,
                }),
            ];
        }).flat(),
        observation({ league: "Ranges", itemKey: "Stale", hour: hour - 7200 }),
    ]);
    const read = async (filters: Record<string, unknown>) =>
        marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league: "Ranges", order: "name-asc", ...filters }),
        );
    const keys = (indexes: number[]) =>
        indexes.map((index) => `Item ${String(index).padStart(2, "0")}`);
    const range = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, index) => from + index);
    const everyFifth = (offset: number) => range(0, 11).map((index) => index * 5 + offset);

    expect(
        (await read({ listingsMin: 10, listingsMax: 19 })).rows.map((row) => row.itemKey),
    ).toEqual(keys(range(9, 18)));
    expect((await read({ sellersMin: 55 })).rows.map((row) => row.itemKey)).toEqual(
        keys(range(0, 5)),
    );
    expect((await read({ priceMin: 50, priceMax: 59.5 })).rows.map((row) => row.itemKey)).toEqual(
        keys(range(50, 59)),
    );
    expect((await read({ salesMin: 5 })).rows.map((row) => row.itemKey)).toEqual(
        keys(everyFifth(4)),
    );
    expect((await read({ salesMax: 1 })).rows.map((row) => row.itemKey)).toEqual([
        ...keys(everyFifth(0)),
        "Stale",
    ]);
    const priced = await read({ priceMin: 0 });
    expect(priced.rows).toHaveLength(50);
    expect(priced.hasMore).toBe(true);
    expect((await read({ priceMin: 0, page: 2 })).rows.map((row) => row.itemKey)).toEqual(
        keys(range(50, 59)),
    );

    expect((await read({ order: "listings-desc" })).rows[0]?.itemKey).toBe("Item 59");
    expect((await read({ order: "listings-asc" })).rows[0]?.itemKey).toBe("Item 00");
    expect((await read({ order: "sellers-desc" })).rows[0]?.itemKey).toBe("Item 00");
    expect((await read({ order: "sales-asc" })).rows[0]?.itemKey).toBe("Stale");
    expect((await read({ order: "oldest" })).rows[0]?.itemKey).toBe("Stale");
    const listingsPage2 = await read({ order: "listings-desc", page: 2 });
    expect(listingsPage2.rows.map((row) => row.itemKey)).toEqual([
        ...keys(range(0, 9).reverse()),
        "Stale",
    ]);
});

it("keeps item history independent of browsing filters and skips the list query for detail routes", async () => {
    statements.length = 0;
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({
            league: "Current",
            item: "Item 0",
            category: "weapons",
            q: "not a match",
            corruption: "true",
        }),
        "history",
    );
    expect(result.history).toHaveLength(20);
    expect(result.rows).toEqual([]);
    expect(result.variants).toEqual([
        expect.objectContaining({ itemKey: "Item 0", identified: true, corrupted: false }),
    ]);
    expect(statements).toHaveLength(7);
    expect(statements.some(({ sql: query }) => query.includes("variant_period"))).toBe(true);
    expect(statements.some(({ sql: query }) => query.includes("market_daily"))).toBe(false);
    expect(
        statements.filter(({ sql: query }) =>
            query.includes(getTableName(tStashCurrencyHourly.poe1)),
        ),
    ).toHaveLength(1);
    // Stash and exchange seasons come from the coverage rollup, not a scan of every hourly row.
    expect(
        statements.filter(({ sql: query }) =>
            query.includes(getTableName(tStashHourCoverage.poe1)),
        ),
    ).toHaveLength(2);
});

it("merges every listing currency into divines through same-league rates, whatever the display currency", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    await upsertStashCurrencyHourly(
        db as unknown as TDatabase,
        [
            ["Merged", 150],
            ["Other", 10],
        ].map(([league, chaosPerDivine]) => ({
            realm: "pc",
            league: league as string,
            marketId: `${divineId}|${chaosId}`,
            hour: hour - 3600,
            volumeTraded: { [divineId]: 10, [chaosId]: 10 * (chaosPerDivine as number) },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        })),
    );
    await insertMarket([
        observation({
            league: "Merged",
            hour: hour - 3600,
            prices: {
                chaos: { count: 1, min: 300, median: 300, max: 300 },
                divine: {
                    count: 1,
                    min: 2,
                    mean: 2,
                    p10: 2,
                    p25: 2,
                    median: 2,
                    p75: 2,
                    p90: 2,
                    max: 2,
                },
                fragment: { count: 4, min: 1, median: 1, max: 1 },
            },
            // Delisted prices convert at the hour's rate too.
            delistedPrices: { chaos: { count: 9, min: 150, median: 150, max: 150 } },
        }),
        observation({
            league: "Merged",
            prices: { chaos: { count: 1, min: 450, median: 450, max: 450 } },
        }),
    ]);
    const filters = marketFiltersSchema.parse({ league: "Merged", item: "Example" });
    const inChaos = await marketData(
        db as unknown as TDatabase,
        { ...filters, currency: "chaos" },
        "history",
    );
    expect(inChaos.historyUnit).toBe("divine");
    expect(inChaos.history.map((row) => row.merged)).toMatchObject([
        // 300 chaos and 2 divine at 150 chaos per divine; the fragment has no rate.
        { count: 2, unconverted: 4, min: 2, median: 2, max: 2, mean: null },
        // An hour without its own exchange observation reuses the previous hour's rate.
        { count: 1, unconverted: 0, median: 3 },
    ]);
    expect(inChaos.history.map((row) => row.mergedDelisted)).toMatchObject([
        { count: 9, unconverted: 0, median: 1 },
        null,
    ]);
    expect(inChaos.history.map((row) => row.priceRates)).toEqual([
        { divine: 1, chaos: 150 },
        { divine: 1, chaos: 150 },
    ]);
    const inDivine = await marketData(db as unknown as TDatabase, filters, "history");
    expect(inDivine.historyUnit).toBe("divine");
    expect(inDivine.history.map((row) => [row.merged, row.priceRates])).toEqual(
        inChaos.history.map((row) => [row.merged, row.priceRates]),
    );
    // The item's variant is listed in chaos; divine's rate is the latest hour's (reused) one.
    expect(inDivine.chaosRates).toEqual({ chaos: 1, divine: 150 });
    expect(inDivine.variants.map((variant) => [variant.listingCount, variant.prices])).toEqual([
        [1, { chaos: { count: 1, min: 450, median: 450, max: 450 } }],
    ]);
    const list = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Merged" }),
        "list",
    );
    // The list does not reuse a previous-hour divine rate for its exchange rows.
    expect(list.chaosRates).toEqual({ chaos: 1 });
});

it("uses the current exchange divine rate for list rows, leaving it absent when untraded", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const snapshot = (at: number, divineVolume: number, chaosVolume: number) => ({
        realm: "pc",
        league: "DivineRate",
        marketId: `${divineId}|${chaosId}`,
        hour: at,
        volumeTraded: { [divineId]: divineVolume, [chaosId]: chaosVolume },
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(hour - 3600, 1, 150),
        snapshot(hour, 1, 200),
    ]);
    await insertMarket(
        observation({
            league: "DivineRate",
            prices: { divine: { count: 1, min: 1, median: 1, max: 1 } },
        }),
    );
    const filters = marketFiltersSchema.parse({ league: "DivineRate" });
    const current = await marketData(db as unknown as TDatabase, filters, "list");
    expect(current.exchangeUnit).toBe("divine");
    expect(current.exchange).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ name: "Divine Orb", price: 1, current: true }),
            expect.objectContaining({ name: "Chaos Orb", price: 1 / 200, current: true }),
        ]),
    );
    expect(current.chaosRates.divine).toBe(200);
    expect(current.priceRates).toEqual({ divine: 1, chaos: 200 });

    await upsertStashCurrencyHourly(db as unknown as TDatabase, [snapshot(hour, 0, 0)]);
    const untraded = await marketData(db as unknown as TDatabase, filters, "list");
    // The exchange rows keep the day's earlier rate, but stash prices do not convert at it.
    expect(untraded.exchange).toEqual(
        expect.arrayContaining([
            expect.objectContaining({ name: "Divine Orb", price: 1, current: false }),
            expect.objectContaining({ name: "Chaos Orb", price: 1 / 150, current: false }),
        ]),
    );
    expect(untraded.chaosRates).not.toHaveProperty("divine");
});

it("prices exchange-traded items from the exchange and leaves out their stash listings", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const wisdomId = "Metadata/Items/Currency/CurrencyIdentification";
    const portalId = "Metadata/Items/Currency/CurrencyPortal";
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "Exchange",
        marketId,
        hour: at,
        volumeTraded,
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(`${divineId}|${chaosId}`, hour, { [divineId]: 10, [chaosId]: 2000 }),
        // Without trades in the latest completed hour, the newest traded day prices the pair.
        snapshot(`${wisdomId}|${chaosId}`, hour, { [wisdomId]: 0, [chaosId]: 0 }),
        snapshot(`${wisdomId}|${chaosId}`, hour - 7200, { [wisdomId]: 500, [chaosId]: 1 }),
        snapshot(`${wisdomId}|${chaosId}`, hour - 90000, { [wisdomId]: 1, [chaosId]: 1 }),
        // Listed but untraded items still come from the exchange, without a price.
        snapshot(`${portalId}|${chaosId}`, hour, { [portalId]: 0, [chaosId]: 0 }),
    ]);
    await insertMarket([
        observation({ league: "Exchange", itemKey: "Example" }),
        ...["Scroll of Wisdom", "Portal Scroll"].map((name) =>
            observation({
                league: "Exchange",
                itemKey: name,
                name: "",
                baseType: name,
                frameType: 5,
            }),
        ),
    ]);
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Exchange" }),
        "list",
    );
    expect(result.rows.map((row) => row.itemKey)).toEqual(["Example"]);
    expect(result.exchangeUnit).toBe("divine");
    // Dearest first. Volumes are divines per hour since the league's first exchange hour (26 hours).
    expect(result.exchange).toEqual([
        expect.objectContaining({
            name: "Divine Orb",
            price: 1,
            current: true,
            volume: expect.closeTo(10 / 26, 9),
            pair: { quoteId: chaosId, name: "Chaos Orb", rate: 200 },
        }),
        expect.objectContaining({
            name: "Chaos Orb",
            category: "currency",
            price: 1 / 200,
            via: { itemId: divineId, name: "Divine Orb" },
        }),
        expect.objectContaining({
            name: "Scroll of Wisdom",
            // 0.002 chaos at the day's 200 chaos per divine.
            price: 0.002 / 200,
            via: { itemId: chaosId, name: "Chaos Orb" },
            current: false,
            hour: hour - 7200,
            // The trade 25 hours back falls outside the 24 charted hours but on the day before.
            recentVolume: {
                hourly: [...Array<number>(21).fill(0), 500, 0, 0],
                daily: [0, 0, 0, 0, 0, 1, 500],
            },
        }),
        expect.objectContaining({ name: "Portal Scroll", price: null, volume: null, hour: null }),
    ]);
    const searched = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "Exchange", q: "wisdom", category: "currency" }),
        "list",
    );
    expect(searched.exchange.map((row) => row.name)).toEqual(["Scroll of Wisdom"]);
});

it("prices only watched stash markets, exchange items and pairs", async () => {
    const league = "Watched";
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const wisdomId = "Metadata/Items/Currency/CurrencyIdentification";
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league,
        marketId,
        hour: at,
        volumeTraded,
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(`${divineId}|${chaosId}`, hour - 7200, { [divineId]: 10, [chaosId]: 1900 }),
        snapshot(`${divineId}|${chaosId}`, hour, { [divineId]: 10, [chaosId]: 2000 }),
        snapshot(`${wisdomId}|${chaosId}`, hour, { [wisdomId]: 500, [chaosId]: 1 }),
    ]);
    const chaosPrices = { chaos: { count: 2, min: 5, median: 5, max: 5 } };
    await insertMarket([
        observation({ league, itemKey: "Watched", name: "Watched", prices: chaosPrices }),
        observation({ league, itemKey: "Watched", name: "Watched", corrupted: true }),
        observation({ league, itemKey: "Unwatched", name: "Unwatched", likelySales: 9 }),
    ]);
    await refreshStashRollups(db as unknown as TDatabase);
    const stash = {
        kind: "stash" as const,
        itemKey: "Watched",
        identified: true,
        corrupted: false,
        signatureKind: "",
        signatureValue: "",
    };
    const input = watchListPricesInputSchema.parse({
        league,
        entries: [
            stash,
            { kind: "exchange", itemId: chaosId },
            { kind: "pair", itemId: divineId, quoteId: chaosId },
            { kind: "pair", itemId: divineId, quoteId: wisdomId },
        ],
    });
    const result = await getWatchListMarkets(db as unknown as TDatabase, input);
    expect(result.league).toBe(league);
    expect(result.stash.map((row) => [row.itemKey, row.corrupted])).toEqual([["Watched", false]]);
    expect(result.stash[0]!.prices).toEqual(chaosPrices);
    expect(result.exchangeUnit).toBe("divine");
    expect(result.exchange.map((row) => [row.name, row.price])).toEqual([["Chaos Orb", 1 / 200]]);
    expect(result.pairs).toEqual([
        {
            itemId: divineId,
            quoteId: chaosId,
            name: "Divine Orb",
            quoteName: "Chaos Orb",
            rate: 200,
            hour,
            current: true,
            change24h: expect.closeTo(200 / 190 - 1, 9),
            change7d: expect.closeTo(200 / 190 - 1, 9),
            units24h: 20,
        },
        // No market trades the pair, so it has no rate.
        {
            itemId: divineId,
            quoteId: wisdomId,
            name: "Divine Orb",
            quoteName: "Scroll of Wisdom",
            rate: null,
            hour: null,
            current: false,
            change24h: null,
            change7d: null,
            units24h: 0,
        },
    ]);
    // Nothing watched reads no stash rows; PoE 2 lists have no stash markets.
    const empty = await getWatchListMarkets(
        db as unknown as TDatabase,
        watchListPricesInputSchema.parse({ league, entries: [] }),
    );
    expect([empty.stash, empty.exchange, empty.pairs]).toEqual([[], [], []]);
    const poe2 = await getWatchListMarkets(
        db as unknown as TDatabase,
        watchListPricesInputSchema.parse({ realm: "poe2", league, entries: [stash] }),
    );
    expect(poe2.stash).toEqual([]);
});

it("keeps latest-hour trades and display rates when projecting a searched currency category", async () => {
    const league = "Late Directory";
    const chaos = "Metadata/Items/Currency/CurrencyRerollRare";
    const divine = "Metadata/Items/Currency/CurrencyModValues";
    const alchemy = "Metadata/Items/Currency/CurrencyUpgradeToRare";
    const pairs = [
        [divine, 200],
        [alchemy, 2],
    ] as const;
    await upsertStashCurrencyHourly(
        db as unknown as TDatabase,
        pairs.map(([item, price]) => ({
            realm: "pc",
            league,
            hour,
            marketId: `${item}|${chaos}`,
            volumeTraded: { [item]: 1, [chaos]: price },
        })),
    );
    const market = tStashCurrencyMarket.poe1;
    await db
        .update(market)
        .set({ firstHour: hour + 3600 })
        .where(and(eq(market.league, league), eq(market.marketId, `${alchemy}|${chaos}`)));
    const result = await getMarketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({
            league,
            category: "currency",
            q: "ALCH",
        }),
        "list",
    );
    expect(result.exchange).toEqual([
        expect.objectContaining({
            itemId: alchemy,
            name: "Orb of Alchemy",
            current: true,
            // 2 chaos at 200 chaos per divine.
            price: 2 / 200,
        }),
    ]);
    expect(result.priceRates).toEqual({ divine: 1, chaos: 200 });
    expect(result.chaosRates.divine).toBe(200);
});

it("lists exchange-only PoE 2 leagues in divines, from the latest completed hour first", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const exaltedId = "Metadata/Items/Currency/CurrencyAddModToRare";
    const runeId = "Metadata/Items/SoulCores/RuneFire";
    const transmuteId = "Metadata/Items/Currency/CurrencyUpgradeToMagic";
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "poe2",
        league: "Forbidden Rites",
        marketId,
        hour: at,
        volumeTraded,
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(`${divineId}|${exaltedId}`, hour, { [divineId]: 2, [exaltedId]: 800 }),
        // After the latest completed hour, so no hourly price reads it. The day's totals count it.
        snapshot(`${divineId}|${exaltedId}`, hour + 3600, { [divineId]: 1, [exaltedId]: 999 }),
        snapshot(`${chaosId}|${exaltedId}`, hour - 3600, { [chaosId]: 10, [exaltedId]: 5 }),
        snapshot(`${chaosId}|${exaltedId}`, hour, { [chaosId]: 0, [exaltedId]: 0 }),
        snapshot(`${runeId}|${divineId}`, hour, { [runeId]: 10, [divineId]: 1 }),
        // Without a divine pair, it converts through exalted. It is not traded against the rune,
        // so the rune's item page does not read this market.
        snapshot(`${transmuteId}|${exaltedId}`, hour, { [transmuteId]: 10, [exaltedId]: 1 }),
        // A public league trading in the same hour, with fewer snapshots.
        {
            ...snapshot(`${divineId}|${exaltedId}`, hour, { [divineId]: 1, [exaltedId]: 50 }),
            league: "Standard",
        },
        // A private league with the most snapshots, which is never listed.
        ...[
            hour - 7200,
            hour - 3600,
            hour,
            hour - 10800,
            hour - 14400,
            hour - 18000,
            hour - 21600,
        ].map((at) => ({
            ...snapshot(`${divineId}|${exaltedId}`, at, { [divineId]: 1, [exaltedId]: 50 }),
            league: "Chiba league (PL87141)",
        })),
    ]);
    const filters = { league: "", q: "", days: "7", category: "all" } as const;
    const result = await getPoe2MarketExchange(db as unknown as TDatabase, filters);
    expect(result.seasons.slice(0, 2)).toEqual([
        { league: "Forbidden Rites", firstHour: hour - 3600, latestHour: hour },
        { league: "Standard", firstHour: hour, latestHour: hour },
    ]);
    expect(result.seasons.some((season) => season.league.endsWith("(PL87141)"))).toBe(false);
    expect(result.filters.league).toBe("Forbidden Rites");
    const privateLeague = await getPoe2MarketExchange(db as unknown as TDatabase, {
        ...filters,
        league: "Chiba league (PL87141)",
    });
    expect(privateLeague).toMatchObject({ season: undefined, rows: [] });
    const rites = await getPoe2MarketExchange(db as unknown as TDatabase, {
        ...filters,
        league: "Forbidden Rites",
    });
    expect(rites.unit).toBe("divine");
    // Chaos last traded an hour earlier, for half an exalted each. That converts at the day's
    // exalted rate: 3 divine for 1,799 exalted over every stored hour of the day.
    const chaosPrice = 0.5 * (3 / 1799);
    // The value display's rates come from the same rows; annul is untraded, so it is absent.
    expect(rites.priceRates).toEqual({ divine: 1, exalted: 400, chaos: 1 / chaosPrice });
    expect(rites.orbRates).toEqual({
        hour,
        rates: [
            { from: "divine", to: "exalted", rate: 400 },
            { from: "exalted", to: "divine", rate: 1 / 400 },
        ],
    });
    expect(privateLeague.orbRates.rates).toEqual([]);
    // Dearest first.
    expect(rites.rows).toEqual([
        expect.objectContaining({ name: "Divine Orb", category: "currency", price: 1, hour }),
        expect.objectContaining({
            name: "Desert Rune",
            category: "runes",
            price: 0.1,
            current: true,
            via: { itemId: divineId, name: "Divine Orb" },
        }),
        expect.objectContaining({ name: "Exalted Orb", price: 1 / 400, current: true }),
        expect.objectContaining({
            name: "Chaos Orb",
            price: chaosPrice,
            via: { itemId: exaltedId, name: "Exalted Orb" },
            hour: hour - 3600,
            current: false,
        }),
        expect.objectContaining({
            itemId: transmuteId,
            price: 0.1 / 400,
            via: { itemId: exaltedId, name: "Exalted Orb" },
        }),
    ]);
    const runes = await getPoe2MarketExchange(db as unknown as TDatabase, {
        ...filters,
        league: "Forbidden Rites",
        category: "runes",
        q: "desert",
    });
    expect(runes.rows.map((row) => row.name)).toEqual(["Desert Rune"]);
    await refreshExchangeSummaries(db as unknown as TDatabase, "poe2", hour, ["Forbidden Rites"]);
    statements.length = 0;
    // The summary's JSON column keeps 16 significant digits of a double.
    const rounded = (value: unknown): unknown =>
        JSON.parse(
            JSON.stringify(value, (_, entry: unknown) =>
                typeof entry === "number" ? Number(entry.toPrecision(12)) : entry,
            ),
        );
    expect(rounded(await getPoe2MarketExchange(db as unknown as TDatabase, runes.filters))).toEqual(
        rounded(runes),
    );
    expect(statements.some((s) => s.sql.includes("json_arrayagg"))).toBe(false);
    // The PoE 1 market operation prices a poe2 realm's exchange in divines too. Chaos did not
    // trade in the latest hour, so divine has no chaos rate.
    const legacy = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ realm: "poe2", league: "Forbidden Rites" }),
        "list",
    );
    expect(legacy).toMatchObject({ exchangeUnit: "divine", rows: [], chaosRates: {} });
    const item = await getMarketExchangeItem(db as unknown as TDatabase, {
        realm: "poe2",
        league: "Forbidden Rites",
        days: "7",
        itemId: runeId,
    });
    expect(item).toMatchObject({
        unit: "divine",
        priceRates: { divine: 1, exalted: 400 },
        item: { price: 0.1 },
    });
    expect(item.seasons.map((season) => season.league)).toContain("Forbidden Rites");
    expect(item.history.prices).toEqual([
        {
            hour,
            price: 0.1,
            currencyRates: { exalted: 1 / 400 },
            low: null,
            high: null,
            p25: null,
            p75: null,
            via: divineId,
            units: 10,
        },
    ]);
    // Divine Orb trades against exalted itself, which must not pull in every exalted market.
    statements.length = 0;
    const divineItem = await getMarketExchangeItem(db as unknown as TDatabase, {
        realm: "poe2",
        league: "Forbidden Rites",
        days: "7",
        itemId: divineId,
    });
    expect(divineItem.item).toMatchObject({ price: 1, current: true });
    expect(
        statements.filter(({ params }) => params.includes(`${transmuteId}|${exaltedId}`)),
    ).toEqual([]);
});

it("retains old exchange identities without treating future-only markets as listed", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const scourId = "Metadata/Items/Currency/CurrencyConvertToNormal";
    const alchemyId = "Metadata/Items/Currency/CurrencyUpgradeToRare";
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            realm: "pc",
            league: "IdentityLifetime",
            marketId: `${scourId}|${chaosId}`,
            hour: hour - 90000,
            volumeTraded: { [scourId]: 1, [chaosId]: 10 },
        },
        {
            realm: "pc",
            league: "IdentityLifetime",
            marketId: `${alchemyId}|${chaosId}`,
            hour: hour + 3600,
            volumeTraded: { [alchemyId]: 1, [chaosId]: 5 },
        },
    ]);
    await seedDivineRate("IdentityLifetime", 200, hour - 90000);
    await insertMarket(
        ["Orb of Scouring", "Orb of Alchemy"].map((name) =>
            observation({
                league: "IdentityLifetime",
                itemKey: name,
                name: "",
                baseType: name,
                frameType: 5,
            }),
        ),
    );
    const result = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({ league: "IdentityLifetime" }),
        "list",
    );
    expect(result.rows.map((row) => row.itemKey)).toEqual(["Orb of Alchemy"]);
    expect(result.exchange).toEqual(
        expect.arrayContaining([
            expect.objectContaining({
                name: "Orb of Scouring",
                // 10 chaos at that day's 200 chaos per divine.
                price: 10 / 200,
                hour: hour - 90000,
                current: false,
            }),
        ]),
    );
    expect(result.exchange.some((row) => row.name === "Orb of Alchemy")).toBe(false);
});

it("shows non-core rates in Divine without letting them set the headline or trend", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const taintedId = "Metadata/Items/Currency/CurrencyHellscapeAddModToRare";
    const teardropId = "Metadata/Items/Currency/CurrencyHellscapeUpgradeModTier";
    const otherId = "Metadata/Items/Currency/CurrencyPortal";
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "ExchangeItem",
        marketId,
        hour: at,
        volumeTraded,
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    const yesterday = hour - 86400;
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        // Before the 7-day period, so outside the history.
        snapshot(`${teardropId}|${taintedId}`, hour - 7 * 86400, {
            [teardropId]: 1,
            [taintedId]: 1,
        }),
        snapshot(`${teardropId}|${taintedId}`, yesterday, { [teardropId]: 6, [taintedId]: 12 }),
        snapshot(`${taintedId}|${chaosId}`, yesterday, { [taintedId]: 1, [chaosId]: 300 }),
        {
            ...snapshot(`${teardropId}|${taintedId}`, hour, { [teardropId]: 4, [taintedId]: 4 }),
            lowestRatio: { [teardropId]: 1, [taintedId]: 0.9 },
            highestRatio: { [teardropId]: 1, [taintedId]: 1.2 },
        },
        snapshot(`${taintedId}|${chaosId}`, hour, { [taintedId]: 1, [chaosId]: 320 }),
        // The other item's own Divine Orb market gives the pair's rate a divine equivalent.
        snapshot(`${taintedId}|${divineId}`, yesterday, { [taintedId]: 2, [divineId]: 3 }),
        snapshot(`${taintedId}|${divineId}`, hour, { [taintedId]: 1, [divineId]: 2 }),
        snapshot(`${divineId}|${chaosId}`, hour, { [divineId]: 1, [chaosId]: 160 }),
        snapshot(`${teardropId}|${divineId}`, hour, { [teardropId]: 2, [divineId]: 5 }),
        // Unrelated markets are not read.
        snapshot(`${otherId}|${chaosId}`, hour, { [otherId]: 10, [chaosId]: 1 }),
    ]);
    statements.length = 0;
    const result = await getMarketExchangeItem(db as unknown as TDatabase, {
        realm: "pc",
        league: "ExchangeItem",
        days: "7",
        itemId: teardropId,
    });
    expect(result).toMatchObject({
        league: "ExchangeItem",
        latestHour: hour,
        historyStart: hour - 7 * 86400 + 3600,
        unit: "divine",
        priceRates: { divine: 1, chaos: 160 },
        item: {
            name: "Tainted Divine Teardrop",
            price: 2.5,
            current: true,
            via: { itemId: divineId, name: "Divine Orb" },
            pair: { quoteId: taintedId, name: "Tainted Exalted Orb", rate: 1 },
        },
        history: {
            prices: [
                {
                    hour: yesterday,
                    price: null,
                    currencyRates: {},
                    low: null,
                    high: null,
                    via: null,
                    units: 6,
                },
                {
                    hour,
                    price: 2.5,
                    currencyRates: { chaos: 1 / 160 },
                    low: null,
                    high: null,
                    via: divineId,
                    units: 6,
                },
            ],
            pairs: [
                {
                    quoteId: taintedId,
                    divine: 2,
                    hours: [
                        { hour: yesterday, rate: 2, low: null, high: null, units: 6 },
                        { hour, rate: 1, low: 0.9, high: 1.2, units: 4 },
                    ],
                },
                { quoteId: divineId, divine: 2.5 },
            ],
        },
    });
    expect(result.item?.history.slice(-2)).toEqual([null, 2.5]);
    expect(statements.filter(({ params }) => params.includes(`${otherId}|${chaosId}`))).toEqual([]);
    const unknown = await getMarketExchangeItem(db as unknown as TDatabase, {
        realm: "pc",
        league: "ExchangeItem",
        days: "7",
        itemId: "Metadata/Items/Unknown",
    });
    expect(unknown.item).toBeNull();
});

it("limits Divine Orb's history to its anchor and most traded pairs", async () => {
    const currency = (id: string) => `Metadata/Items/Currency/${id}`;
    const chaosId = currency("CurrencyRerollRare");
    const divineId = currency("CurrencyModValues");
    const exaltedId = currency("CurrencyAddModToRare");
    const portalId = currency("CurrencyPortal");
    const others = [
        "CurrencyUpgradeToRare",
        "CurrencyRerollMagic",
        "CurrencyUpgradeRandomly",
        "CurrencyCorrupt",
        "CurrencyRerollSocketNumbers",
        "CurrencyRerollImplicit",
        "CurrencyRerollSocketColours",
        "CurrencyRerollSocketLinks",
        "CurrencyUpgradeToMagic",
    ].map(currency);
    const snapshot = (marketId: string, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "ExchangeDivine",
        marketId,
        hour,
        volumeTraded,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(`${divineId}|${chaosId}`, { [divineId]: 1, [chaosId]: 160 }),
        snapshot(`${exaltedId}|${divineId}`, { [exaltedId]: 4, [divineId]: 1 }),
        // The first has the fewest Divine Orbs traded, so it falls outside the eight other pairs.
        ...others.map((id, index) =>
            snapshot(`${id}|${divineId}`, { [id]: 10, [divineId]: index + 1 }),
        ),
        // Portal Scroll does not trade against Divine Orb, so its chaos market is not read.
        snapshot(`${portalId}|${chaosId}`, { [portalId]: 10, [chaosId]: 1 }),
    ]);
    statements.length = 0;
    const result = await getMarketExchangeItem(db as unknown as TDatabase, {
        realm: "pc",
        league: "ExchangeDivine",
        days: "7",
        itemId: divineId,
    });
    expect(result.item).toMatchObject({ name: "Divine Orb", price: 1, current: true });
    expect(result.priceRates).toEqual({ divine: 1, chaos: 160 });
    expect(result.history.pairs.map((pair) => pair.quoteId).toSorted()).toEqual(
        [chaosId, exaltedId, ...others.slice(1)].toSorted(),
    );
    expect(statements.filter(({ params }) => params.includes(`${portalId}|${chaosId}`))).toEqual(
        [],
    );
    const rank = statements.find(({ sql }) => sql.includes("ranked_pairs"))!;
    const [top] = await connection.query<RowDataPacket[]>(rank.sql, rank.params);
    expect(top).toHaveLength(8);
    // The first two are now tied in eighth place. Both candidates must reach the stable sort.
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            ...snapshot(`${others[0]}|${divineId}`, { [others[0]!]: 10, [divineId]: 1 }),
            hour: hour - 3600,
        },
    ]);
    const [tied] = await connection.query<RowDataPacket[]>(rank.sql, rank.params);
    expect(tied).toHaveLength(9);
});

it("prices an exchange item without its low volume pair, from the stored traded hours", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const mirrorId = "Metadata/Items/Currency/CurrencyDuplicate";
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "ExchangeThin",
        marketId,
        hour: at,
        volumeTraded,
    });
    const thinHour = hour - 3600;
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        ...Array.from({ length: 20 }, (_, index) => hour - index * 3600).flatMap((at) => [
            snapshot(`${mirrorId}|${divineId}`, at, { [mirrorId]: 1, [divineId]: 1000 }),
            snapshot(`${divineId}|${chaosId}`, at, { [divineId]: 1, [chaosId]: 400 }),
        ]),
        snapshot(`${mirrorId}|${chaosId}`, thinHour, { [mirrorId]: 2, [chaosId]: 130_000 }),
    ]);
    const input = { realm: "pc" as const, league: "ExchangeThin" };
    const result = await getMarketExchangeItem(db as unknown as TDatabase, {
        ...input,
        days: "7",
        itemId: mirrorId,
    });
    expect(result.item).toMatchObject({ price: 1000, via: { itemId: divineId } });
    // The thin chaos trades were worth 65,000 chaos each, 162.5 divine at 400 chaos per divine.
    expect(result.item?.history.filter((price) => price !== null)).toEqual([1000, 1000]);
    expect(result.history.prices.find((point) => point.hour === thinHour)).toMatchObject({
        price: 1000,
        via: divineId,
    });
    expect(result.history.pairs.map(({ quoteId, lowVolume }) => ({ quoteId, lowVolume }))).toEqual([
        { quoteId: divineId, lowVolume: false },
        { quoteId: chaosId, lowVolume: true },
    ]);
    const { prices } = await getMarketExchangePrices(db as unknown as TDatabase, {
        ...input,
        itemIds: [mirrorId],
    });
    expect(prices.get(mirrorId)?.price).toBe(1000);
    // A quote item states the same price in that item, here chaos.
    const quoted = await getMarketExchangePrices(db as unknown as TDatabase, {
        ...input,
        itemIds: [mirrorId],
        quoteId: chaosId,
    });
    expect(quoted.prices.get(mirrorId)?.price).toBe(400_000);
    expect(quoted.prices.get(chaosId)?.price).toBe(1);
});

it("orders names in both directions and uses the latest observation for recency", async () => {
    await insertMarket([
        observation({ league: "Ordering", itemKey: "Alpha", hour: hour - 3600 }),
        observation({ league: "Ordering", itemKey: "Beta", hour: hour - 7200 }),
        observation({ league: "Ordering", itemKey: "Gamma", hour }),
    ]);
    for (const [order, expected] of [
        ["name-asc", ["Alpha", "Beta", "Gamma"]],
        ["name-desc", ["Gamma", "Beta", "Alpha"]],
        ["newest", ["Gamma", "Alpha", "Beta"]],
    ] as const) {
        const result = await marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league: "Ordering", order }),
        );
        expect(result.rows.map((row) => row.itemKey)).toEqual(expected);
    }
});

it("lists crafting base markets apart from uniques of the same base type", async () => {
    const league = "BaseMarkets";
    const base = (signatureValue: string, likelySales: number, median: number) =>
        observation({
            league,
            itemKey: "Twilight Regalia",
            name: null,
            baseType: "Twilight Regalia",
            frameType: 2,
            signatureKind: "base",
            signatureValue,
            likelySales,
            prices: { chaos: { count: 3, min: median, median, max: median } },
        });
    await insertMarket([
        base("ilvl 86+ · 6 links", 4, 30),
        base("ilvl 86+ · 1–5 links · Quality 30%+", 2, 20),
        base("ilvl 74–83 · 1–5 links", 1, 10),
        observation({
            league,
            itemKey: "Example Unique",
            name: "Example Unique",
            baseType: "Twilight Regalia",
        }),
    ]);
    await seedDivineRate(league, 60);
    const list = (input: Record<string, unknown>) =>
        marketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league, currency: "chaos", ...input }),
            "list",
        );
    const bases = await list({ category: "armour-bases" });
    // Bases have likely sales and sort by them, like any other market.
    expect(bases.rows.map((row) => [row.signatureValue, row.periodSales, row.category])).toEqual([
        ["ilvl 86+ · 6 links", 4, "armour-bases"],
        ["ilvl 86+ · 1–5 links · Quality 30%+", 2, "armour-bases"],
        ["ilvl 74–83 · 1–5 links", 1, "armour-bases"],
    ]);
    expect(bases.rows[0]?.baseDescription).toBe("Body Armour · Int · Level 84");
    const values = async (input: Record<string, unknown>) =>
        (await list({ category: "armour-bases", ...input })).rows.map((row) => row.signatureValue);
    expect(await values({ baseLinks: "6" })).toEqual(["ilvl 86+ · 6 links"]);
    expect(await values({ quality: "25" })).toEqual(["ilvl 86+ · 1–5 links · Quality 30%+"]);
    expect(await values({ ilvl: "80" })).toEqual(["ilvl 74–83 · 1–5 links"]);
    expect(await values({ baseClass: "Helmet" })).toEqual([]);
    expect(await values({ attributes: "int", order: "price-desc" })).toEqual([
        "ilvl 86+ · 6 links",
        "ilvl 86+ · 1–5 links · Quality 30%+",
        "ilvl 74–83 · 1–5 links",
    ]);
    const unique = await list({ category: "armour" });
    expect(unique.rows.map((row) => row.itemKey)).toEqual(["Example Unique"]);
    expect(unique.rows[0]?.baseDescription).toBeNull();
    const page = await marketData(
        db as unknown as TDatabase,
        marketFiltersSchema.parse({
            league,
            currency: "chaos",
            category: "armour-bases",
            item: "Twilight Regalia",
            kind: "base",
            value: "ilvl 86+ · 6 links",
        }),
        "history",
    );
    expect(page.baseDescription).toBe("Body Armour · Int · Level 84");
    // 30 chaos at 60 chaos per divine.
    expect(page.history.map((row) => row.merged?.median)).toEqual([0.5]);
    expect(page.variants.map((row) => row.signatureValue).sort()).toEqual([
        "ilvl 74–83 · 1–5 links",
        "ilvl 86+ · 1–5 links · Quality 30%+",
        "ilvl 86+ · 6 links",
    ]);
});

it("prices requested exchange items as the list does, bridging through chaos and stale days", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const wisdomId = "Metadata/Items/Currency/CurrencyIdentification";
    const portalId = "Metadata/Items/Currency/CurrencyPortal";
    const scarabId = marketExchangeItemId("poe1", "Breach Scarab of the Dreamer")!;
    const snapshot = (marketId: string, at: number, volumeTraded: Record<string, number>) => ({
        realm: "pc",
        league: "ExchangePrices",
        marketId,
        hour: at,
        volumeTraded,
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        snapshot(`${divineId}|${chaosId}`, hour, { [divineId]: 10, [chaosId]: 2000 }),
        snapshot(`${scarabId}|${divineId}`, hour, { [scarabId]: 10, [divineId]: 1 }),
        snapshot(`${wisdomId}|${chaosId}`, hour - 86400, { [wisdomId]: 1000, [chaosId]: 2 }),
        snapshot(`${wisdomId}|${chaosId}`, hour, { [wisdomId]: 0, [chaosId]: 0 }),
        snapshot(`${wisdomId}|${chaosId}`, hour - 7200, { [wisdomId]: 500, [chaosId]: 1 }),
        snapshot(`${portalId}|${chaosId}`, hour, { [portalId]: 0, [chaosId]: 0 }),
    ]);
    await refreshStashRollups(db as unknown as TDatabase);
    const input = {
        realm: "pc",
        league: "ExchangePrices",
        itemIds: [scarabId, wisdomId, portalId],
        includeVolume: true,
    };
    const result = await getMarketExchangePrices(db as unknown as TDatabase, input);
    expect(result.latestHour).toBe(hour);
    expect(result.prices.get(scarabId)).toEqual({
        price: 0.1,
        latestPrice: 0.1,
        hour,
        units24h: 10,
    });
    // Priced over the last 24 hours, without the day-old trade; it did not trade in the latest hour.
    expect(result.prices.get(wisdomId)).toEqual({
        // 0.002 chaos at 200 chaos per divine.
        price: 0.002 / 200,
        latestPrice: null,
        hour: hour - 7200,
        units24h: 500,
    });
    expect(result.prices.has(portalId)).toBe(false);
    // In chaos, the scarab bridges through divine and the scroll trades directly.
    const inChaos = await getMarketExchangePrices(db as unknown as TDatabase, {
        ...input,
        quoteId: chaosId,
    });
    expect(inChaos.prices.get(scarabId)).toEqual({
        price: 20,
        latestPrice: 20,
        hour,
        units24h: 10,
    });
    expect(inChaos.prices.get(wisdomId)).toEqual({
        price: 0.002,
        latestPrice: null,
        hour: hour - 7200,
        units24h: 500,
    });
    expect(inChaos.prices.has(portalId)).toBe(false);
    // Nothing is priced in an item that has no price itself.
    const inPortal = await getMarketExchangePrices(db as unknown as TDatabase, {
        ...input,
        quoteId: portalId,
    });
    expect(inPortal.prices.size).toBe(0);
    expect(await getMarketExchangeLeagues(db as unknown as TDatabase, "pc")).toContain(
        "ExchangePrices",
    );
});

it("reads each beast and temple market's latest merchant ask, converting other currencies", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const league = "Recipes";
    const ask = (currency: string, median: number) => ({
        [currency]: { count: 1, min: median, median, max: median },
    });
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            realm: "pc",
            league,
            marketId: `${divineId}|${chaosId}`,
            hour: hour - 3600,
            volumeTraded: { [divineId]: 1, [chaosId]: 200 },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        },
    ]);
    const beast = (overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league,
            name: null,
            itemKey: "Vivid Vulture",
            baseType: "Vivid Vulture",
            frameType: 2,
            signatureKind: "beast",
            listingCount: 5,
            ...overrides,
        });
    await insertMarket([
        beast({ prices: ask("chaos", 2) }),
        beast({ hour: hour - 3600, prices: ask("chaos", 9) }),
        beast({ tab: "", hour: hour, prices: ask("chaos", 1) }),
        beast({ itemKey: "Cave Beast", baseType: "Cave Beast", hour: hour - 30 * 3600 }),
        beast({
            itemKey: "Farrul, First of the Plains",
            baseType: "Farrul, First of the Plains",
            name: "Farrul, First of the Plains",
            frameType: 3,
            signatureKind: "",
            hour: hour - 3600,
            listingCount: 2,
            prices: ask("divine", 1),
        }),
        ...[
            ["Locus of Corruption", 50],
            ["", 1],
        ].map(([rooms, median]) =>
            observation({
                league,
                name: "",
                itemKey: "Chronicle of Atzoatl",
                baseType: "Chronicle of Atzoatl",
                frameType: 5,
                signatureKind: "temple",
                signatureValue: String(rooms),
                listingCount: 3,
                prices: ask("chaos", Number(median)),
            }),
        ),
    ]);
    const listings = await findCraftingRecipeListings(db as unknown as TDatabase, league, "chaos", [
        { itemKey: "Vivid Vulture" },
        { itemKey: "Farrul, First of the Plains" },
        { itemKey: "Cave Beast" },
        { itemKey: "Chronicle of Atzoatl", rooms: "Locus of Corruption" },
    ]);
    expect(Object.fromEntries(listings)).toEqual({
        "Vivid Vulture": { unitPrice: 2, listingCount: 5, hour },
        "Farrul, First of the Plains": {
            unitPrice: 200,
            listingCount: 2,
            hour: hour - 3600,
            exchange: { currency: "divine", unitPrice: 1, rate: 200 },
        },
        "Chronicle of Atzoatl|Locus of Corruption": { unitPrice: 50, listingCount: 3, hour },
    });
});

it("reads corrupted Forbidden jewel markets by exact signature beside clean recipe markets", async () => {
    const league = "ForbiddenIdentify";
    const unidentified = "unid:2DItems/Jewels/PuzzlePieceJewel_CleansingFire";
    const asks = (min: number, p25: number, median: number) => ({
        chaos: { count: 12, min, p25, median, max: median },
    });
    const flame = (overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league,
            name: "Forbidden Flame",
            baseType: "Crimson Jewel",
            corrupted: true,
            listingCount: 12,
            ...overrides,
        });
    await insertMarket([
        flame({
            itemKey: unidentified,
            identified: false,
            signatureKind: "forbidden-jewel-level",
            signatureValue: "ilvl 86-",
            prices: asks(4000, 4500, 5000),
        }),
        flame({
            itemKey: "Forbidden Flame",
            signatureKind: "forbidden-jewel",
            signatureValue: "Deadeye",
            prices: asks(20_000, 21_000, 22_000),
        }),
        // The uncorrupted market of the same notable is another market.
        flame({
            itemKey: "Forbidden Flame",
            corrupted: false,
            signatureKind: "forbidden-jewel",
            signatureValue: "Deadeye",
            prices: asks(1, 1, 1),
        }),
        // A corrupted beast is not the clean beast market read beside them.
        ...[false, true].map((corrupted) =>
            observation({
                league,
                name: null,
                itemKey: "Vivid Vulture",
                baseType: "Vivid Vulture",
                frameType: 2,
                signatureKind: "beast",
                corrupted,
                listingCount: 5,
                prices: asks(corrupted ? 1 : 2, 2, 2),
            }),
        ),
    ]);
    const signature = (value: string, identified: boolean) => ({
        kind: identified ? "forbidden-jewel" : "forbidden-jewel-level",
        value,
        identified,
        corrupted: true,
    });
    const find = (ask: RecipeAsk) =>
        findCraftingRecipeListings(
            db as unknown as TDatabase,
            league,
            "chaos",
            [
                { itemKey: "Vivid Vulture" },
                { itemKey: unidentified, signature: signature("ilvl 86-", false) },
                { itemKey: "Forbidden Flame", signature: signature("Deadeye", true) },
                { itemKey: "Forbidden Flame", signature: signature("Ascendant", true) },
            ],
            undefined,
            ask,
        ).then(Object.fromEntries);
    expect(await find("lowest")).toEqual({
        "Vivid Vulture": { unitPrice: 2, listingCount: 5, hour },
        [`${unidentified}|forbidden-jewel-level|ilvl 86-|false|true`]: {
            unitPrice: 4000,
            listingCount: 12,
            hour,
        },
        "Forbidden Flame|forbidden-jewel|Deadeye|true|true": {
            unitPrice: 20_000,
            listingCount: 12,
            hour,
        },
    });
    const quartile = mergeMarketPrices(asks(4000, 4500, 5000), () => 1)!.p25;
    expect(
        (await find("lower-quartile"))[`${unidentified}|forbidden-jewel-level|ilvl 86-|false|true`],
    ).toEqual({ unitPrice: quartile, listingCount: 12, hour });
    const input = { itemKey: unidentified, signature: signature("ilvl 86-", false) };
    const output = { itemKey: "Forbidden Flame", signature: signature("Deadeye", true) };
    const { listings, quartiles } = await findJewelListings(
        db as unknown as TDatabase,
        league,
        [input, output],
        [input],
    );
    expect(listings.size).toBe(2);
    expect(Object.fromEntries(quartiles)).toEqual({
        [`${unidentified}|forbidden-jewel-level|ilvl 86-|false|true`]: {
            unitPrice: quartile,
            listingCount: 12,
            hour,
        },
    });
});

it("prices boss drops from the latest eligible merchant hour and exact item state", async () => {
    const league = "BossRota";
    const ask = (name: string, price: number, overrides: Partial<TStashUniqueHourlyI> = {}) =>
        observation({
            league,
            name,
            itemKey: name,
            prices: { chaos: { min: price, max: price, median: price, count: 1 } },
            ...overrides,
        });
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        ask("Dying Sun", 60, { hour: hour - 3600 }),
        ask("Dying Sun", 90, { listingCount: 4, likelySales: 1 }),
        ask("Dying Sun", 90, { hour: hour - 7200, listingCount: 0, likelySales: 2 }),
        ask("Dying Sun", 95, { links: 6, listingCount: 7, likelySales: 12 }),
        ask("Dying Sun", 10, { corrupted: true, likelySales: 8 }),
        ask("Dying Sun", 1, { league: "OtherBossRota" }),
        ask("Dying Sun", 1, { tab: "other" }),
        ask("Cortex", 100, { baseType: "Map (Tier 16)", corrupted: true }),
        ask("Replica Cortex", 1, { baseType: "Map (Tier 16)", corrupted: true }),
        ask("Doryani's Invitation", 75, { corrupted: true }),
        ask("Doryani's Invitation", 1),
        ask("Sublime Vision", 80, { itemKey: "unid:Vision", identified: false }),
        ask("Sublime Vision", 2),
        ask("Voidstorm", 4, {
            baseType: "Voidstorm Support",
            iconAsset: "2DItems/Gems/Voidstorm",
            signatureKind: "gem",
            signatureValue: "Level 1–2 · Quality 0–19%",
        }),
        ask("Voidstorm", 99, {
            baseType: "Voidstorm Support",
            signatureKind: "gem",
            signatureValue: "Level 3 (max) · Quality 20%",
        }),
        ask("Voidwalker", 3, { hour: hour - 24 * 3600 }),
        ask("Unidentified Watcher's Eye (2-mod)", 500),
    ]);
    const quotes = await findBossStashQuotes(db as unknown as TDatabase, league, [
        ["Cortex", 1, "map-entry"],
        ["Doryani's Invitation", 15, "corrupted"],
        ["Dying Sun", 2],
        ["Sublime Vision", 2, "unidentified"],
        ["Voidstorm Support", 10, "gem"],
        ["Voidwalker", 32],
        ["Unidentified Watcher's Eye (2-mod)", 40, "unpriced"],
    ]);
    const gemMarket = quotes.get("Voidstorm Support")!.market!;
    expect(quotes.get("Dying Sun")).toMatchObject({ listings: 11, likelySales24h: 15 });
    const gem = new URL(gemMarket.href, "https://example.invalid");
    expect(gem.pathname).toBe("/1/market/items/Voidstorm");
    expect(Object.fromEntries(gem.searchParams)).toMatchObject({
        league,
        identified: "true",
        corrupted: "false",
        kind: "gem",
        value: "Level 1–2 · Quality 0–19%",
    });
    expect(gemMarket.iconAsset).toBe("2DItems/Gems/Voidstorm");
    expect(gem.searchParams.has("links")).toBe(false);
    expect(quotes.get("Unidentified Sublime Vision")!.market!.href).toContain("unid%3AVision");
    expect(
        new Map(
            [...quotes].map(([key, { source, unitChaos, hour }]) => [
                key,
                { source, unitChaos, hour },
            ]),
        ),
    ).toEqual(
        new Map([
            ["Cortex", { source: "stash", unitChaos: 100, hour }],
            ["Doryani's Invitation", { source: "stash", unitChaos: 75, hour }],
            ["Dying Sun", { source: "stash", unitChaos: 90, hour }],
            ["Unidentified Sublime Vision", { source: "stash", unitChaos: 80, hour }],
            ["Voidstorm Support", { source: "stash", unitChaos: 4, hour }],
        ]),
    );
});

it("prices a boss drop whose asks have a cheap tier at its lowest ask", async () => {
    const league = "BossCheapTier";
    const database = db as unknown as TDatabase;
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    await upsertStashCurrencyHourly(database, [
        {
            realm: "pc",
            league,
            marketId: `${divineId}|${chaosId}`,
            hour,
            volumeTraded: { [divineId]: 1, [chaosId]: 200 },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        },
    ]);
    const ask = (name: string, overrides: Partial<TStashUniqueHourlyI>) =>
        observation({ league, name, itemKey: name, ...overrides });
    // Cheap rolls listed in chaos on the unlinked market, dear rolls in divine on the 6-link one.
    const cheap = { count: 300, min: 2, p10: 4, p25: 10, median: 30, p75: 60, p90: 80, max: 100 };
    const dear = { count: 600, min: 1, p10: 1, p25: 1, median: 2, p75: 5, p90: 9, max: 50 };
    await upsertStashUniqueHourly(database, [
        ask("Nebulis", { listingCount: 300, prices: { chaos: cheap } }),
        ask("Nebulis", { links: 6, listingCount: 600, prices: { divine: dear } }),
        ask("Dying Sun", {
            listingCount: 50,
            prices: { chaos: { count: 50, min: 80, p10: 85, p25: 90, median: 100, max: 200 } },
        }),
        ask("Voidwalker", {
            listingCount: 8,
            prices: { chaos: { count: 8, min: 1, p10: 1, p25: 1, median: 100, max: 120 } },
        }),
    ]);
    const merged = mergeMarketPrices({ chaos: cheap, divine: dear }, (currency) =>
        currency === "divine" ? 200 : 1,
    )!;
    expect(marketProtectedAsk(merged)).toBe(merged.median);
    const quotes = await findBossStashQuotes(database, league, [
        ["Nebulis", 40],
        ["Dying Sun", 2],
        ["Voidwalker", 32],
    ]);
    expect(quotes.get("Nebulis")).toMatchObject({ listings: 900, hour });
    expect(quotes.get("Nebulis")!.unitChaos).toBe(2);
    // Asks that agree, and a cheap tier of fewer than ten listings, keep the locked ask.
    expect(quotes.get("Dying Sun")!.unitChaos).toBe(80);
    expect(quotes.get("Voidwalker")!.unitChaos).toBe(100);
});

it("prices boss entries by open Apex level or invitation and uses verified Foulborn asks", async () => {
    const league = "BossMarkets";
    const database = db as unknown as TDatabase;
    const chronicle = "Chronicle of Atzoatl";
    const regular = "Apex of Atzoatl · Area level 83";
    const uber = "Apex of Atzoatl · Area level 84";
    const bow = "Foulborn Xoph's Inception";
    const wand = "Foulborn Tulfall";
    const ask = (itemKey: string, median: number, overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league,
            itemKey,
            prices: { chaos: { min: median, max: median, median, count: 1 } },
            ...overrides,
        });
    await upsertStashUniqueHourly(database, [
        ask(chronicle, 1, { signatureKind: "temple", signatureValue: "" }),
        ask(chronicle, 2, { signatureKind: "temple-room", signatureValue: "Apex of Atzoatl" }),
        ask(chronicle, 31, { signatureKind: "temple-room", signatureValue: regular }),
        ask(chronicle, 145, { signatureKind: "temple-room", signatureValue: uber }),
        ask("Polaric Invitation", 17, { name: null, identified: false, corrupted: true }),
        ask("Polaric Invitation", 0, { prices: {}, hour: hour - 3600 }),
        ask("Screaming Invitation", 125, { listingCount: 456, hour: hour - 3600 }),
        ask("Screaming Invitation", 124, { listingCount: 6, corrupted: true }),
        ask("Screaming Invitation", 0, { prices: {} }),
        ask("unid:bow", 1, { name: bow, identified: false }),
        ask("unid:bow", 12, {
            name: bow,
            identified: false,
            signatureKind: "foulborn",
            signatureValue: "Foulborn",
            hour: hour - 3600,
        }),
        ask(bow, 35, { name: bow, signatureKind: "foulborn", signatureValue: "Mod A" }),
        ask(wand, 50, { name: wand, signatureKind: "foulborn", signatureValue: "Mod A" }),
        ask(wand, 20, { name: wand, signatureKind: "foulborn", signatureValue: "Mod B" }),
        ask(wand, 3, {
            name: wand,
            signatureKind: "foulborn",
            signatureValue: "Mod B",
            corrupted: true,
        }),
    ]);
    const quotes = await findBossStashQuotes(database, league, [
        [regular, 1, "temple-room"],
        [uber, 1, "temple-room"],
        ["Polaric Invitation", 1, "invitation"],
        ["Screaming Invitation", 1, "invitation"],
        [bow, 11.11, "foulborn"],
        [wand, 2.22, "foulborn"],
    ]);
    expect(quotes.get(regular)?.unitChaos).toBe(31);
    expect(quotes.get(uber)?.unitChaos).toBe(145);
    expect(quotes.get("Polaric Invitation")).toMatchObject({
        unitChaos: 17,
        invitationState: "corrupted",
    });
    expect(quotes.get("Screaming Invitation")).toMatchObject({
        unitChaos: 125,
        listings: 456,
        hour: hour - 3600,
        invitationState: "uncorrupted",
        market: { href: expect.stringContaining("corrupted=false") },
    });
    expect(quotes.get(bow)).toMatchObject({ unitChaos: 12, foulbornState: "unidentified" });
    expect(quotes.get(wand)).toMatchObject({ unitChaos: 20, foulbornState: "identified" });
    for (const level of [regular, uber]) {
        const link = new URL(quotes.get(level)!.market!.href, "https://example.invalid");
        expect(Object.fromEntries(link.searchParams)).toMatchObject({
            kind: "temple-room",
            value: level,
        });
    }
});

it("prices normal and Uber Forbidden drops from their own unidentified item level markets", async () => {
    const league = "ForbiddenRotas";
    const database = db as unknown as TDatabase;
    const inputs = [
        ["eater-of-worlds", "Forbidden Flesh", "ilvl 86-", 100],
        ["uber-eater-of-worlds", "Forbidden Flesh", "ilvl 87+", 500],
        ["searing-exarch", "Forbidden Flame", "ilvl 86-", 200],
        ["uber-searing-exarch", "Forbidden Flame", "ilvl 87+", 800],
    ] as const;
    const ask = (name: string, level: string, median: number, identified = false) =>
        observation({
            league,
            name,
            baseType: name === "Forbidden Flame" ? "Crimson Jewel" : "Cobalt Jewel",
            itemKey: identified ? name : `unid:${name}`,
            identified,
            corrupted: true,
            signatureKind: level ? "forbidden-jewel-level" : "",
            signatureValue: level,
            listingCount: 3,
            likelySales: 2,
            prices: { chaos: { count: 3, min: median, median, max: median } },
        });
    await upsertStashUniqueHourly(database, [
        ...inputs.slice(0, 3).map(([, name, level, price]) => ask(name, level, price)),
        ask("Forbidden Flame", "", 1),
        ask("Forbidden Flame", "ilvl 87+", 2, true),
    ]);
    const rota = async (boss: (typeof inputs)[number][0]) =>
        (
            await loadBossRota(database, bossRotaInputSchema.parse({ league, boss }))
        ).encounters[0]!.drops.find((drop) => drop.name.startsWith("Unidentified Forbidden"))!;
    expect((await rota("uber-searing-exarch")).quote).toBeNull();
    await upsertStashUniqueHourly(database, [
        { ...ask("Forbidden Flame", "ilvl 87+", 800), hour: hour - 3600 },
        { ...ask("Forbidden Flame", "ilvl 87+", 0), prices: {}, likelySales: 0 },
    ]);
    for (const [boss, name, band, price] of inputs) {
        const drop = await rota(boss);
        expect(drop.name).toBe(`Unidentified ${name} (${band})`);
        expect(drop.quote).toMatchObject({ unitChaos: price, listings: 3, likelySales24h: 2 });
        expect(drop.valueChaos).toBeCloseTo(price * drop.quantityPerKill);
        const link = new URL(drop.market!.href, "https://example.invalid");
        expect(Object.fromEntries(link.searchParams)).toMatchObject({
            identified: "false",
            kind: "forbidden-jewel-level",
            value: band,
        });
    }
});

it("values a solo Shaper rota from both captured markets in the same league", async () => {
    const league = "SoloShaper";
    const database = db as unknown as TDatabase;
    const chaos = marketExchangeItemId("poe1", "Chaos Orb")!;
    const quoted = [
        ...[1, 2, 3, 4].map(
            (i) => [`Metadata/Items/MapFragments/CurrencyShaperFragment${i}`, 3] as const,
        ),
        ...["Fragment of Shape", "Fragment of Knowledge"].map(
            (name) => [marketExchangeItemId("poe1", name)!, 20] as const,
        ),
    ];
    await upsertStashCurrencyHourly(
        database,
        quoted.map(([id, price]) => ({
            realm: "pc",
            league,
            hour,
            marketId: `${id}|${chaos}`,
            volumeTraded: { [id]: 100, [chaos]: 100 * price },
        })),
    );
    // Exchange prices are read in divines, so chaos needs its Divine Orb market to quote them.
    await seedDivineRate(league, 200);
    await upsertStashUniqueHourly(database, [
        observation({
            league,
            itemKey: "Dying Sun",
            name: "Dying Sun",
            prices: { chaos: { min: 50, median: 50, max: 50, count: 1 } },
        }),
    ]);
    const result = await loadBossRota(
        database,
        bossRotaInputSchema.parse({ league, boss: "shaper", runs: 10 }),
    );
    expect(result.chaosPerDivine).toBe(200);
    expect(result.encounters).toHaveLength(1);
    expect(result.encounters[0]?.total).toEqual({
        entryChaos: 120,
        lootChaos: null,
        profitChaos: null,
        pricedLootChaos: 210,
        profitFromPricedDropsChaos: 90,
    });
    expect(result.encounters[0]?.entries.every((row) => row.quote?.source === "exchange")).toBe(
        true,
    );
    expect(result.encounters[0]?.entries.every((row) => row.quote?.units24h === 100)).toBe(true);
});

it("reads Cluster Jewel base markets' latest merchant asks by their signature value", async () => {
    const league = "ClusterRecipes";
    const minion = "Minions deal 10% increased Damage · 12 passives · ilvl 84+";
    const cluster = (overrides: Partial<TStashUniqueHourlyI>) =>
        observation({
            league,
            name: null,
            itemKey: "Large Cluster Jewel",
            baseType: "Large Cluster Jewel",
            frameType: 2,
            signatureKind: "base",
            signatureValue: minion,
            listingCount: 4,
            ...overrides,
        });
    const ask = (median: number) => ({ chaos: { count: 1, min: median, median, max: median } });
    await insertMarket([
        cluster({ prices: ask(2900) }),
        cluster({ hour: hour - 3600, prices: ask(2500) }),
        cluster({ tab: "", prices: ask(1) }),
        cluster({
            signatureValue: "Minions deal 10% increased Damage · 12 passives · ilvl 75–83",
            prices: ask(15),
        }),
        cluster({
            itemKey: "Small Cluster Jewel",
            baseType: "Small Cluster Jewel",
            signatureValue: "4% increased maximum Life · 3 passives · ilvl 84+",
            hour: hour - 7200,
            listingCount: 2,
            prices: ask(3),
        }),
    ]);
    const listings = await findCraftingRecipeListings(db as unknown as TDatabase, league, "chaos", [
        { itemKey: "Large Cluster Jewel", base: minion },
        {
            itemKey: "Large Cluster Jewel",
            base: "10% increased Spell Damage · 12 passives · ilvl 84+",
        },
        {
            itemKey: "Small Cluster Jewel",
            base: "4% increased maximum Life · 3 passives · ilvl 84+",
        },
    ]);
    expect(Object.fromEntries(listings)).toEqual({
        [`Large Cluster Jewel|${minion}`]: { unitPrice: 2900, listingCount: 4, hour },
        "Small Cluster Jewel|4% increased maximum Life · 3 passives · ilvl 84+": {
            unitPrice: 3,
            listingCount: 2,
            hour: hour - 7200,
        },
    });
});

it("prices a market at its spike-protected, lowest or lower-quartile merchant ask across listing currencies", async () => {
    const chaosId = "Metadata/Items/Currency/CurrencyRerollRare";
    const divineId = "Metadata/Items/Currency/CurrencyModValues";
    const league = "LowestAsks";
    const minion = "Minions deal 10% increased Damage · 12 passives · ilvl 84+";
    const spell = "10% increased Spell Damage · 12 passives · ilvl 84+";
    await upsertStashCurrencyHourly(db as unknown as TDatabase, [
        {
            realm: "pc",
            league,
            marketId: `${divineId}|${chaosId}`,
            hour,
            volumeTraded: { [divineId]: 1, [chaosId]: 200 },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        },
    ]);
    const cluster = (signatureValue: string, prices: TStashUniqueHourlyI["prices"]) =>
        observation({
            league,
            name: null,
            itemKey: "Large Cluster Jewel",
            baseType: "Large Cluster Jewel",
            frameType: 2,
            signatureKind: "base",
            signatureValue,
            listingCount: 6,
            prices,
        });
    const prices = {
        // One divine (200 chaos) undercuts the cheapest chaos ask.
        [minion]: {
            chaos: { count: 2, min: 300, p25: 350, median: 400, max: 500 },
            divine: { count: 4, min: 1, p25: 2, median: 3, max: 9 },
        },
        [spell]: {
            chaos: { count: 3, min: 50, p25: 60, median: 80, max: 90 },
            divine: { count: 3, min: 2, p25: 2, median: 2, max: 2 },
        },
    };
    await insertMarket([cluster(minion, prices[minion]), cluster(spell, prices[spell])]);
    const markets = [minion, spell].map((base) => ({ itemKey: "Large Cluster Jewel", base }));
    const find = (ask?: RecipeAsk) =>
        findCraftingRecipeListings(
            db as unknown as TDatabase,
            league,
            "chaos",
            markets,
            undefined,
            ask,
        ).then(Object.fromEntries);
    expect(await find("lowest")).toEqual({
        [`Large Cluster Jewel|${minion}`]: {
            unitPrice: 200,
            listingCount: 6,
            hour,
            exchange: { currency: "divine", unitPrice: 1, rate: 200 },
        },
        [`Large Cluster Jewel|${spell}`]: { unitPrice: 50, listingCount: 6, hour },
    });
    // The lower quartile merges both currencies' asks, divine at the hour's 200 chaos.
    const rates: Record<string, number> = { chaos: 1, divine: 200 };
    const merged = (base: keyof typeof prices) =>
        mergeMarketPrices(prices[base], (currency) => rates[currency])!;
    const quartile = (base: keyof typeof prices) => merged(base).p25;
    expect(quartile(minion)).toBeGreaterThan(200);
    expect(quartile(minion)).toBeLessThan(400);
    const { listings, quartiles } = await findJewelListings(
        db as unknown as TDatabase,
        league,
        markets,
    );
    expect(Object.fromEntries(listings)).toEqual(await find("lowest"));
    expect(Object.fromEntries(quartiles)).toEqual(await find("lower-quartile"));
    expect(await find("lower-quartile")).toEqual({
        [`Large Cluster Jewel|${minion}`]: { unitPrice: quartile(minion), listingCount: 6, hour },
        [`Large Cluster Jewel|${spell}`]: { unitPrice: quartile(spell), listingCount: 6, hour },
    });
    // The spike-protected ask, the default, merges them too. The one divine (200 chaos) is under
    // half the merged median, so the minion market falls to its 10th percentile.
    expect(marketProtectedAsk(merged(minion))).toBe(merged(minion).p10);
    expect(merged(minion).p10).toBeGreaterThan(200);
    expect(await find()).toEqual({
        [`Large Cluster Jewel|${minion}`]: {
            unitPrice: merged(minion).p10,
            listingCount: 6,
            hour,
        },
        [`Large Cluster Jewel|${spell}`]: { unitPrice: 50, listingCount: 6, hour },
    });
});

it("lists yellow beast species as one Yellow Beast market, beside red beasts", async () => {
    const league = "Yellow";
    const ask = (median: number, count: number) => ({
        chaos: { count, min: median, median, max: median },
    });
    const beast = (itemKey: string, overrides: Partial<TStashUniqueHourlyI> = {}) =>
        observation({
            league,
            name: null,
            itemKey,
            baseType: itemKey,
            frameType: 2,
            signatureKind: "beast",
            ...overrides,
        });
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        beast("Cave Beast", { listingCount: 3, likelySales: 1, prices: ask(2, 3) }),
        beast("Arctic Wolf", { listingCount: 1, likelySales: 2, prices: ask(6, 1) }),
        beast("Vivid Vulture", { listingCount: 2, prices: ask(50, 2) }),
    ]);
    // A species pushed in a later request merges with the hour's stored species.
    await upsertStashUniqueHourly(db as unknown as TDatabase, [
        beast("Cave Beast", { hour: hour - 3600, listingCount: 4, prices: ask(3, 4) }),
        beast("Barrow Ape", { listingCount: 4, prices: ask(2, 4) }),
    ]);
    const read = (filters: Record<string, unknown>, view: "list" | "history" = "list") =>
        getMarketData(
            db as unknown as TDatabase,
            marketFiltersSchema.parse({ league, currency: "chaos", ...filters }),
            view,
        );
    const beasts = await read({ category: "beasts", order: "price-desc" });
    expect(
        beasts.rows.map(({ itemKey, listingCount, periodSales, category }) => ({
            itemKey,
            listingCount,
            periodSales,
            category,
        })),
    ).toEqual([
        { itemKey: "Vivid Vulture", listingCount: 2, periodSales: 0, category: "beasts" },
        { itemKey: "Yellow Beast", listingCount: 8, periodSales: 3, category: "beasts" },
    ]);
    expect(beasts.rows[1]?.prices?.chaos).toMatchObject({ count: 8, min: 2, max: 6 });
    expect((await read({ category: "all" })).rows.map((row) => row.itemKey).sort()).toEqual([
        "Vivid Vulture",
        "Yellow Beast",
    ]);
    expect((await read({ category: "beasts", q: "yellow" })).rows).toMatchObject([
        { itemKey: "Yellow Beast" },
    ]);
    const item = await read({ item: "Yellow Beast", kind: "beast" }, "history");
    expect(item.history.map((row) => [row.hour, row.listingCount])).toEqual([
        [hour - 3600, 4],
        [hour, 8],
    ]);
    // Crafting still prices each species from its own rows.
    const listings = await findCraftingRecipeListings(db as unknown as TDatabase, league, "chaos", [
        { itemKey: "Cave Beast" },
    ]);
    expect(Object.fromEntries(listings)).toMatchObject({ "Cave Beast": { listingCount: 3 } });
});

it("stores each market once, keeps its latest description and spends no IDs on known markets", async () => {
    const database = db as unknown as TDatabase;
    const markets = () =>
        db.select().from(tStashMarket.poe1).where(eq(tStashMarket.poe1.league, "Narrow"));
    await upsertStashUniqueHourly(database, [
        observation({
            league: "Narrow",
            hour: hour - 3600,
            name: "Old",
            signatureData: { b: 1, a: 2 },
        }),
        observation({ league: "Narrow", name: "New", signatureData: { a: 2, b: 1 } }),
    ]);
    const [market] = await markets();
    expect(await markets()).toHaveLength(1);
    expect(market).toMatchObject({ name: "New", signatureData: { a: 2, b: 1 } });
    expect(
        await db
            .select({ hour: tStashMarketHour.poe1.hour })
            .from(tStashMarketHour.poe1)
            .where(eq(tStashMarketHour.poe1.marketId, market!.id))
            .orderBy(tStashMarketHour.poe1.hour),
    ).toEqual([{ hour: hour - 3600 }, { hour }]);

    const [{ lastId }] = await db
        .select({ lastId: sql<number>`max(${tStashMarket.poe1.id})`.mapWith(Number) })
        .from(tStashMarket.poe1);
    // Re-delivered hours of a known market with an unchanged description write no market row.
    await upsertStashUniqueHourly(database, [
        observation({ league: "Narrow", name: "New", signatureData: { b: 1, a: 2 } }),
    ]);
    await upsertStashUniqueHourly(database, [observation({ league: "Narrow", itemKey: "Added" })]);
    const added = (await markets()).find((entry) => entry.itemKey === "Added");
    expect(added?.id).toBe(lastId + 1);
});

it("lists no season for Ruthless, solo self-found or private leagues stored before they were dropped", async () => {
    const database = db as unknown as TDatabase;
    const leagues = [
        "Ruthless Narrow",
        "SSF Narrow",
        "Chiba league (PL87141)",
        "Tracked Narrow",
    ] as const;
    await upsertStashUniqueHourly(
        database,
        leagues.map((league) => observation({ league, likelySales: 1 })),
    );
    const { seasons } = await getMarketData(database, marketFiltersSchema.parse({}));
    expect(seasons.map((season) => season.league)).toContain("Tracked Narrow");
    expect(
        seasons.filter((season) => (leagues as readonly string[]).includes(season.league)),
    ).toEqual([expect.objectContaining({ league: "Tracked Narrow" })]);
});

it.each(["pc", "poe2"])(
    "replays settled short-term exchange rankings on MySQL for %s",
    async (realm) => {
        const database = db as unknown as TDatabase;
        const chaos = "Metadata/Items/Currency/CurrencyRerollRare";
        const divine = "Metadata/Items/Currency/CurrencyModValues";
        const leagues = ["Rank A", "Rank B", "Rank C", "Rank Gap", "Rank D"];
        await upsertStashCurrencyHourly(
            database,
            leagues.flatMap((league, index) =>
                Array.from({ length: 200 }, (_, h) => ({
                    realm,
                    league,
                    hour: hour - (10000 - index * 250 - h) * 3600,
                    marketId: `${chaos}|${divine}`,
                    volumeTraded: {
                        [chaos]: league === "Rank Gap" && h >= 24 ? 0 : 100,
                        [divine]: h < 24 ? 100 : h < 42 ? 110 : h < 48 ? 125 : 132,
                    },
                })),
            ),
        );
        const data = await getExchangeRankings(
            database,
            rankingInput.parse({ realm, league: "Rank D", hour: 24, days: "1", backtest: "yes" }),
        );
        expect(data.comparisons).toEqual(["Rank C", "Rank B", "Rank A"]);
        expect(data.rows).toHaveLength(1);
        expect(data.rows[0]).toMatchObject({
            itemId: chaos,
            passed: true,
            price: 1,
            volume: 2400,
            median: 0.25,
            buy: 1.1,
            sell: 1.32,
        });
        expect(data.rows[0]?.actual).toBeCloseTo(0.2);
        const weekly = await getExchangeRankings(
            database,
            rankingInput.parse({ realm, league: "Rank D", hour: 24, days: "7", backtest: "yes" }),
        );
        expect(weekly.timingOffsets).toEqual([-12, -6, 0, 6]);
        expect(weekly.settled).toBe(true);
        expect(weekly.rows[0]).toMatchObject({
            passed: true,
            checks: { timing: true },
            timing: { priced: 12, wins: 12 },
        });
        expect(weekly.rows[0]?.timing?.worst).toBeCloseTo(0.164);
        expect(weekly.rows[0]?.timing?.samples.map((s) => s.league)).toEqual(weekly.comparisons);
        expect(weekly.rows[0]?.timing?.samples[0]?.net[0]).toBeCloseTo(0.2804);
        expect(weekly.backtests).toHaveLength(4);
        expect(weekly.comparisons).toEqual(["Rank C", "Rank B", "Rank A"]);
        const chart = await getExchangeRankingChart(database, {
            realm: rankingInput.parse({ realm }).realm,
            league: "Rank D",
            hour: 24,
            endHour: 48,
            itemId: chaos,
        });
        expect(chart.hours).toHaveLength(25);
        expect(chart.series.map((s) => s.league)).toEqual(["Rank D", ...data.comparisons]);
        for (const series of chart.series) {
            expect(series.prices[0]).toBe(1);
            expect(series.prices.at(-1)).toBe(1.25);
        }
    },
);

it.each(["pc", "poe2"] as const)(
    "reuses %s category summaries until a same-count correction",
    async (realm) => {
        const database = db as unknown as TDatabase;
        const league = "Summaries";
        const divine = "Metadata/Items/Currency/CurrencyModValues";
        const unit =
            realm === "pc"
                ? "Metadata/Items/Currency/CurrencyRerollRare"
                : "Metadata/Items/Currency/CurrencyAddModToRare";
        const snapshot = (at: number, rate: number) => ({
            realm,
            league,
            hour: at,
            marketId: `${divine}|${unit}`,
            volumeTraded: { [divine]: 10, [unit]: 10 * rate },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        });
        const read = async (q = "") => {
            if (realm === "poe2") {
                const { rows, priceRates, orbRates } = await getPoe2MarketExchange(database, {
                    league,
                    category: "currency",
                    days: "7",
                    q,
                });
                return { rows, priceRates, orbRates };
            }
            const { exchange, priceRates, chaosRates } = await getMarketData(
                database,
                marketFiltersSchema.parse({ league, realm, category: "currency", q }),
                "list",
            );
            return { rows: exchange, priceRates, chaosRates };
        };
        await upsertStashCurrencyHourly(database, [
            snapshot(hour - 3600, 150),
            snapshot(hour, 200),
        ]);
        const live = await read();
        expect(live.rows.find((r) => r.itemId === divine)?.price).toBe(1);
        expect(live.rows.find((r) => r.itemId === unit)?.price).toBe(1 / 200);
        expect(live.priceRates).toEqual({ divine: 1, [realm === "pc" ? "chaos" : "exalted"]: 200 });
        await refreshExchangeSummaries(database, realm, hour, [league]);
        statements.length = 0;
        await refreshExchangeSummaries(database, realm, hour, [league]);
        expect(await read()).toEqual(live);
        expect((await read("divine")).rows).toEqual(live.rows.filter((r) => r.itemId === divine));
        expect(statements.some((s) => s.sql.includes("json_arrayagg"))).toBe(false);
        await upsertStashCurrencyHourly(database, [snapshot(hour, 300)]);
        const corrected = await read();
        expect(corrected.rows.find((r) => r.itemId === unit)?.price).toBe(1 / 300);
        await refreshExchangeSummaries(database, realm, hour, [league]);
        statements.length = 0;
        expect(await read()).toEqual(corrected);
        expect(statements.some((s) => s.sql.includes("json_arrayagg"))).toBe(false);
    },
);
