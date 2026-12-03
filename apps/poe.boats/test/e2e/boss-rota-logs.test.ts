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
import { tBossRotaLog } from "~/db/schema/boss-rota.log";
import { handleMcpRequest } from "~/mcp/server.server";
import {
    deleteBossRotaLog,
    listBossRotaLogs,
    saveBossRotaLog,
} from "~/operations/boss-rota-logs.server";
import type { OperationContext } from "~/operations/operation";
import type { SavedRota } from "~/schemas/boss-rota-logs";

let container: StartedMySqlContainer;
let pool: Pool;
let mysql: MySql2Database;
function context(userId: string | null = "owner"): OperationContext {
    const unused = async () => {
        throw new Error("No catalog needed for rota logs");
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
function rota(n: number, kills = 2): SavedRota {
    return {
        id: `00000000-0000-4000-8000-00000000000${n}`,
        startedAt: `2026-12-0${n}T10:00:00.000Z`,
        divine: 170,
        log: {
            kills,
            entryPerKill: 12,
            drops: [
                { name: "Dying Sun", pool: "Unique Pool", chance: 0.02, unitChaos: 100, count: 1 },
                { name: "Voidwalker", pool: "Unique Pool", chance: 0.32, unitChaos: 5, count: 1 },
            ],
        },
    };
}

beforeAll(async () => {
    container = await new MySqlContainer("mysql:8.4").withDatabase("boss_rota_logs").start();
    pool = createPool(container.getConnectionUri());
    mysql = drizzle({ client: pool });
    await migrate(mysql, {
        migrationsFolder: fileURLToPath(new URL("../../app/db/migrations", import.meta.url)),
    });
});
beforeEach(async () => {
    await mysql.delete(tBossRotaLog);
});
afterAll(async () => {
    await pool?.end();
    await container?.stop();
});

it("keeps tracked rotas on the caller's account and refuses another account's rota id", async () => {
    await expect(listBossRotaLogs(context(null), { league: "Covens" })).rejects.toMatchObject({
        status: 401,
    });
    await saveBossRotaLog(context(), { league: "Covens", boss: "shaper", rota: rota(1) });
    await saveBossRotaLog(context(), { league: "Covens", boss: "elder", rota: rota(2) });
    await saveBossRotaLog(context(), { league: "Standard", boss: "shaper", rota: rota(3) });
    const saved = await saveBossRotaLog(context(), {
        league: "Covens",
        boss: "shaper",
        rota: rota(1, 5),
    });
    expect(saved.rota).toMatchObject({
        ...rota(1, 5),
        league: "Covens",
        boss: "shaper",
        updatedAt: expect.any(String),
    });

    const covens = await listBossRotaLogs(context(), { league: "Covens" });
    expect(covens.rotas.map(({ id, boss, log }) => [id, boss, log.kills])).toEqual([
        [rota(2).id, "elder", 2],
        [rota(1).id, "shaper", 5],
    ]);
    expect(
        (await listBossRotaLogs(context(), { league: "Covens", boss: "shaper" })).rotas,
    ).toHaveLength(1);
    expect((await listBossRotaLogs(context("other"), { league: "Covens" })).rotas).toEqual([]);

    await expect(
        saveBossRotaLog(context("other"), { league: "Covens", boss: "shaper", rota: rota(1, 9) }),
    ).rejects.toMatchObject({ status: 404 });
    await deleteBossRotaLog(context("other"), rota(1).id);
    expect((await listBossRotaLogs(context(), { league: "Covens" })).rotas).toHaveLength(2);
    await deleteBossRotaLog(context(), rota(1).id);
    expect(
        (await listBossRotaLogs(context(), { league: "Covens" })).rotas.map(({ id }) => id),
    ).toEqual([rota(2).id]);
});

const rpcSchema = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });
for (const transport of ["http", "mcp"] as const) {
    it(`${transport} saves, lists and deletes the same rota and refuses anonymous callers`, async () => {
        async function call(
            path: string,
            name: string,
            input: Record<string, unknown>,
            userId: string | null = "owner",
            status = 200,
        ) {
            const caller = context(userId);
            if (transport === "http") {
                const get = path === "/logs";
                const response = await api.request(
                    `https://poe.boats/api/v1/boss-rota${path}${get ? `?${new URLSearchParams(input as Record<string, string>)}` : ""}`,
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
            const parsed = CallToolResultSchema.parse(rpc.result);
            if (status === 200) expect(parsed.isError).not.toBe(true);
            else expect(parsed.isError).toBe(true);
            return parsed.structuredContent;
        }
        const input = { league: "Covens", boss: "shaper", rota: rota(4) };
        await call("/logs/save", "save_boss_rota_log", input, null, 401);
        await call("/logs", "list_boss_rota_logs", { league: "Covens" }, null, 401);
        // Two Unique Pool drops cannot come from a single kill.
        await call(
            "/logs/save",
            "save_boss_rota_log",
            { ...input, rota: rota(4, 1) },
            "owner",
            400,
        );
        await call("/logs/save", "save_boss_rota_log", input);
        await call("/logs/save", "save_boss_rota_log", input, "other", 404);
        expect(await call("/logs", "list_boss_rota_logs", { league: "Covens" })).toMatchObject({
            rotas: [{ id: rota(4).id, boss: "shaper", log: { kills: 2 } }],
        });
        expect(await call("/logs/delete", "delete_boss_rota_log", { id: rota(4).id })).toEqual({
            ok: true,
        });
        expect(await call("/logs", "list_boss_rota_logs", { league: "Covens" })).toEqual({
            rotas: [],
        });
    });
}
