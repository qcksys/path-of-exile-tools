import { fileURLToPath } from "node:url";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { MySqlContainer, type StartedMySqlContainer } from "@testcontainers/mysql";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createPool, type Pool } from "mysql2/promise";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vite-plus/test";
import { z } from "zod";
import { api } from "~/api/router.server";
import type { TDatabase } from "~/db/client";
import { tBossRotaAlert } from "~/db/schema/boss-rota.alert";
import { tPushSubscription } from "~/db/schema/notifications.push-subscription";
import type { sendWebPush } from "~/lib/web-push.server";
import { handleMcpRequest } from "~/mcp/server.server";
import {
    deleteBossRotaAlert,
    getBossRotaAlert,
    saveBossRotaAlert,
    subscribePush,
    unsubscribePush,
} from "~/operations/boss-rota-alerts.server";
import type { OperationContext } from "~/operations/operation";
import { checkBossRotaAlerts } from "~/scheduled/boss-rota-alerts";
import type { BossRotaResult } from "~/schemas/boss-rota";
import { bossRotaAlertStateSchema } from "~/schemas/boss-rota-alerts";

let container: StartedMySqlContainer;
let pool: Pool;
let mysql: MySql2Database;
function context(userId: string | null = "owner"): OperationContext {
    const unused = async () => {
        throw new Error("No catalog needed for alerts");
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
const subscription = (n: number) => ({
    endpoint: `https://push.example/${n}`,
    keys: { p256dh: `p256dh-${n}`, auth: `auth-${n}` },
});
const settings = { league: "Covens", metric: "perKill" as const, thresholdChaos: 100 };

beforeAll(async () => {
    container = await new MySqlContainer("mysql:8.4").withDatabase("boss_alert_test").start();
    pool = createPool(container.getConnectionUri());
    mysql = drizzle({ client: pool });
    await migrate(mysql, {
        migrationsFolder: fileURLToPath(new URL("../../app/db/migrations", import.meta.url)),
    });
});
beforeEach(async () => {
    await mysql.delete(tBossRotaAlert);
    await mysql.delete(tPushSubscription);
});
afterAll(async () => {
    await pool?.end();
    await container?.stop();
});

it("keeps alerts and push subscriptions on the caller's account", async () => {
    await expect(getBossRotaAlert(context(null))).rejects.toMatchObject({ status: 401 });
    await expect(
        saveBossRotaAlert(context(null), { ...settings, secondsPerKill: {}, quantities: {} }),
    ).rejects.toMatchObject({ status: 401 });
    expect(await getBossRotaAlert(context())).toEqual({ alert: null, devices: 0 });

    await subscribePush(context(), subscription(1));
    const saved = await saveBossRotaAlert(context(), {
        ...settings,
        metric: "perHour",
        secondsPerKill: { shaper: 90 },
        quantities: { exarchQuantity: 80 },
    });
    expect(saved).toMatchObject({
        alert: {
            league: "Covens",
            metric: "perHour",
            thresholdChaos: 100,
            secondsPerKill: { shaper: 90 },
            quantities: { exarchQuantity: 80 },
            aboveBosses: [],
        },
        devices: 1,
    });
    expect(await getBossRotaAlert(context("other"))).toEqual({ alert: null, devices: 0 });

    // Another account cannot remove this browser, but subscribing from it moves the endpoint.
    expect((await unsubscribePush(context("other"), subscription(1).endpoint)).devices).toBe(0);
    expect((await getBossRotaAlert(context())).devices).toBe(1);
    expect((await subscribePush(context("other"), subscription(1))).devices).toBe(1);
    expect((await getBossRotaAlert(context())).devices).toBe(0);
    expect((await unsubscribePush(context("other"), subscription(1).endpoint)).devices).toBe(0);

    expect(await deleteBossRotaAlert(context())).toEqual({ ok: true });
    expect((await getBossRotaAlert(context())).alert).toBeNull();
});

function result(net: Record<string, number | null>): BossRotaResult {
    return {
        league: "Covens",
        encounters: Object.entries(net).map(([id, value]) => ({
            id,
            name: id,
            perKill: { profitFromPricedDropsChaos: value },
        })),
    } as unknown as BossRotaResult;
}

it("pushes each boss once when it crosses the threshold and drops expired browsers", async () => {
    await subscribePush(context(), subscription(1));
    await subscribePush(context(), subscription(2));
    await saveBossRotaAlert(context(), {
        ...settings,
        secondsPerKill: {},
        quantities: { exarchQuantity: 80 },
    });
    await saveBossRotaAlert(context("quiet"), { ...settings, secondsPerKill: {}, quantities: {} });
    const config = {
        privateJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" } as const,
        contact: "https://poe.boats",
    };
    let prices: Record<string, number | null> = { shaper: 150, sirus: 50 };
    const load = vi.fn(async () => result(prices));
    const send = vi.fn<typeof sendWebPush>(async (_config, target) =>
        target.endpoint.endsWith("/2") ? "gone" : "sent",
    );

    expect(
        await checkBossRotaAlerts(mysql as unknown as TDatabase, config, { load, send }),
    ).toEqual({
        alerts: 2,
        notified: 1,
        expiredSubscriptions: 1,
    });
    expect(load.mock.calls.map((call) => call.slice(1))).toEqual([
        ["Covens", { exarchQuantity: 80 }],
        ["Covens", {}],
    ]);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![2]).toMatchObject({
        title: "shaper rota above 100c per kill",
        url: "/1/boss-rota/shaper?league=Covens&order=profit&direction=desc&exarchQuantity=80",
    });
    const owner = await getBossRotaAlert(context());
    expect(owner).toMatchObject({ alert: { aboveBosses: ["shaper"] }, devices: 1 });
    // Without a browser, the quiet account's crossing stays unrecorded for later.
    expect((await getBossRotaAlert(context("quiet"))).alert?.aboveBosses).toEqual([]);

    send.mockClear();
    await checkBossRotaAlerts(mysql as unknown as TDatabase, config, { load, send });
    expect(send).not.toHaveBeenCalled();

    prices = { shaper: 90, sirus: 120 };
    await checkBossRotaAlerts(mysql as unknown as TDatabase, config, { load, send });
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![2]).toMatchObject({ title: "sirus rota above 100c per kill" });
    expect((await getBossRotaAlert(context())).alert?.aboveBosses).toEqual(["sirus"]);

    send.mockClear();
    prices = { shaper: 200, sirus: 120 };
    await checkBossRotaAlerts(mysql as unknown as TDatabase, config, { load, send });
    expect(send.mock.calls.map((call) => call[2].title)).toEqual([
        "shaper rota above 100c per kill",
    ]);
});

const rpcSchema = z.object({ result: z.unknown().optional(), error: z.unknown().optional() });
for (const transport of ["http", "mcp"] as const) {
    it(`${transport} saves and reads the same alert and refuses anonymous callers`, async () => {
        async function call(
            path: string,
            name: string,
            input: Record<string, unknown>,
            userId: string | null = "owner",
            status = 200,
        ) {
            const caller = context(userId);
            if (transport === "http") {
                const get = path.endsWith("/get");
                const response = await api.request(
                    `https://poe.boats/api/v1/boss-rota${path}`,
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
        await call("/alert/save", "save_boss_rota_alert", settings, null, 401);
        await call(
            "/alert/save",
            "save_boss_rota_alert",
            { ...settings, thresholdChaos: -5 },
            "owner",
            400,
        );
        await call(
            "/push/subscribe",
            "subscribe_push_notifications",
            { ...subscription(3), endpoint: "http://insecure.example/3" },
            "owner",
            400,
        );
        bossRotaAlertStateSchema.parse(
            await call("/push/subscribe", "subscribe_push_notifications", subscription(3)),
        );
        const saved = bossRotaAlertStateSchema.parse(
            await call("/alert/save", "save_boss_rota_alert", settings),
        );
        expect(saved).toMatchObject({ alert: { thresholdChaos: 100 }, devices: 1 });
        expect(
            bossRotaAlertStateSchema.parse(await call("/alert/get", "get_boss_rota_alert", {})),
        ).toEqual(saved);
        await call("/alert/delete", "delete_boss_rota_alert", {});
        expect(
            bossRotaAlertStateSchema.parse(
                await call("/push/unsubscribe", "unsubscribe_push_notifications", {
                    endpoint: subscription(3).endpoint,
                }),
            ),
        ).toEqual({ alert: null, devices: 0 });
    });
}
