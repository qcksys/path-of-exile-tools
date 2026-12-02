import { fileURLToPath } from "node:url";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { MySqlContainer, type StartedMySqlContainer } from "@testcontainers/mysql";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, expect, it } from "vite-plus/test";
import { z } from "zod";
import { api } from "~/api/router.server";
import type { TDatabase } from "~/db/client";
import { tMarketWatchList } from "~/db/schema/market.watch-list";
import { handleMcpRequest } from "~/mcp/server.server";
import type { OperationContext } from "~/operations/operation";
import {
    addAccountWatchEntry,
    createAccountWatchList,
    deleteAccountWatchList,
    getWatchLists,
    removeAccountWatchEntry,
    updateAccountWatchList,
} from "~/operations/watch-lists.server";
import { type WatchEntry, watchListsSchema } from "~/schemas/watch-lists";

const divine = "Metadata/Items/Currency/CurrencyModValues";
const chaos = "Metadata/Items/Currency/CurrencyRerollRare";

let container: StartedMySqlContainer;
let pool: Pool;
let mysql: MySql2Database;
function context(userId: string | null = "owner"): OperationContext {
    const unused = async () => {
        throw new Error("Watch lists need no catalog");
    };
    return {
        db: mysql as unknown as TDatabase,
        caller: userId
            ? { id: userId, name: "Test", email: "test@example.invalid", role: "user" }
            : null,
        origin: "https://poe.boats",
        loadCatalog: unused,
        loadCraftingRulesets: unused,
        loadWorkbenchCatalog: unused,
        loadCraftingRevision: unused,
    };
}
beforeAll(async () => {
    container = await new MySqlContainer("mysql:8.4").withDatabase("watch_lists_test").start();
    pool = createPool(container.getConnectionUri());
    mysql = drizzle({ client: pool });
    await migrate(mysql, {
        migrationsFolder: fileURLToPath(new URL("../../app/db/migrations", import.meta.url)),
    });
});
beforeEach(async () => {
    await mysql.delete(tMarketWatchList);
});
afterAll(async () => {
    await pool?.end();
    await container?.stop();
});

it("keeps each account's lists private and names exchange entries from the catalog", async () => {
    await expect(getWatchLists(context(null))).rejects.toMatchObject({ status: 401 });
    expect(await getWatchLists(context())).toEqual({ lists: { format: 1, lists: [] } });
    const { lists } = await addAccountWatchEntry(context(), {
        listId: "favorites-poe1",
        entry: { kind: "exchange", itemId: divine, name: "Anything the caller says" },
    });
    expect(lists.lists).toEqual([
        expect.objectContaining({
            id: "favorites-poe1",
            favorite: true,
            entries: [{ kind: "exchange", itemId: divine, name: "Divine Orb" }],
        }),
    ]);
    expect((await getWatchLists(context("other"))).lists.lists).toEqual([]);
    await expect(
        removeAccountWatchEntry(context("other"), {
            listId: "favorites-poe1",
            entry: { kind: "exchange", itemId: divine },
        }),
    ).resolves.toEqual({ lists: { format: 1, lists: [] } });
    expect((await getWatchLists(context())).lists.lists[0]!.entries).toHaveLength(1);
});

it("creates, edits and deletes lists, refusing unknown items and the Favorites delete", async () => {
    const created = await createAccountWatchList(context(), {
        game: "poe2",
        name: "Runes",
        icon: null,
    });
    const id = created.list.id;
    await expect(
        addAccountWatchEntry(context(), {
            listId: id,
            entry: { kind: "exchange", itemId: "Metadata/Items/Currency/Unknown", name: "Fake" },
        }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
        addAccountWatchEntry(context(), {
            listId: id,
            entry: {
                kind: "stash",
                itemKey: "Headhunter",
                identified: true,
                corrupted: false,
                signatureKind: "",
                signatureValue: "",
                name: "Headhunter",
                iconAsset: null,
            },
        }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
        updateAccountWatchList(context(), { id, icon: "Metadata/Items/Currency/Unknown" }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
        updateAccountWatchList(context("other"), { id, name: "Mine now" }),
    ).rejects.toMatchObject({ status: 404 });
    const renamed = await updateAccountWatchList(context(), { id, name: "PoE 2 runes" });
    expect(renamed.lists.lists[0]).toMatchObject({ id, game: "poe2", name: "PoE 2 runes" });
    await addAccountWatchEntry(context(), { listId: "favorites-poe1", entry: chaosEntry() });
    await expect(deleteAccountWatchList(context(), "favorites-poe1")).rejects.toMatchObject({
        status: 409,
    });
    await expect(deleteAccountWatchList(context("other"), id)).rejects.toMatchObject({
        status: 404,
    });
    const deleted = await deleteAccountWatchList(context(), id);
    expect(deleted.lists.lists.map((list) => list.id)).toEqual(["favorites-poe1"]);
});

function chaosEntry(): WatchEntry {
    return { kind: "exchange", itemId: chaos, name: "Chaos Orb" };
}

it("keeps every concurrent add to one account", async () => {
    const ids = [divine, chaos, "Metadata/Items/Currency/CurrencyIdentification"];
    await Promise.all(
        ids.map((itemId) =>
            addAccountWatchEntry(context(), {
                listId: "favorites-poe1",
                entry: { kind: "exchange", itemId, name: "x" },
            }),
        ),
    );
    const { lists } = await getWatchLists(context());
    expect(
        lists.lists[0]!.entries.map((entry) => entry.kind === "exchange" && entry.itemId).sort(),
    ).toEqual([...ids].sort());
});

const rpcSchema = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });
const stateSchema = z.object({ lists: watchListsSchema });
for (const transport of ["http", "mcp"] as const) {
    it(`${transport} reads and edits the same account lists and refuses other callers`, async () => {
        async function call(
            path: string,
            name: string,
            input: Record<string, unknown>,
            { get = false, user = "owner" as string | null, status = 200 } = {},
        ) {
            const caller = context(user);
            if (transport === "http") {
                const url = new URL(`https://poe.boats/api/v1/watch-lists${path}`);
                const response = await api.request(
                    url.href,
                    get
                        ? undefined
                        : {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify(input),
                          },
                    { runtime: async () => caller },
                );
                expect(response.status).toBe(status);
                return response.json();
            }
            const response = await handleMcpRequest(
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
                        params: { name, arguments: input },
                    }),
                }),
                async () => caller,
            );
            const rpc = rpcSchema.parse(await response.json());
            expect(rpc.error).toBeUndefined();
            const result = CallToolResultSchema.parse(rpc.result);
            if (status === 200) expect(result.isError).not.toBe(true);
            else expect(result.isError).toBe(true);
            return result.structuredContent;
        }
        await call("/get", "get_watch_lists", {}, { get: true, user: null, status: 401 });
        const created = z
            .object({ list: z.object({ id: z.string() }) })
            .parse(await call("/create", "create_watch_list", { game: "poe1", name: "Arbitrage" }));
        await call("/entries/add", "add_watch_list_entry", {
            listId: created.list.id,
            entry: {
                kind: "pair",
                itemId: divine,
                quoteId: chaos,
                name: "Divine Orb",
                quoteName: "Chaos Orb",
            },
        });
        await call(
            "/entries/add",
            "add_watch_list_entry",
            { listId: created.list.id, entry: { kind: "exchange", itemId: divine, name: "x" } },
            { user: "other", status: 404 },
        );
        await call("/delete", "delete_watch_list", { id: "favorites-poe1" }, { status: 404 });
        const read = stateSchema.parse(await call("/get", "get_watch_lists", {}, { get: true }));
        expect(read.lists.lists).toEqual([
            expect.objectContaining({
                id: created.list.id,
                name: "Arbitrage",
                entries: [
                    expect.objectContaining({ kind: "pair", itemId: divine, quoteId: chaos }),
                ],
            }),
        ]);
        const removed = stateSchema.parse(
            await call("/entries/remove", "remove_watch_list_entry", {
                listId: created.list.id,
                entry: { kind: "pair", itemId: divine, quoteId: chaos },
            }),
        );
        expect(removed.lists.lists[0]!.entries).toEqual([]);
    });
}
