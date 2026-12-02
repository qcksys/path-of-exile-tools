import * as queries from "~/db/queries/boss-rota-alerts.queries";
import type {
    BossRotaAlertSettings,
    BossRotaAlertState,
    WebPushSubscription,
} from "~/schemas/boss-rota-alerts";
import { OperationError } from "./errors";
import type { OperationContext } from "./operation";

function owner(context: OperationContext) {
    if (!context.caller) throw new OperationError("Authentication required.", 401);
    return context.caller.id;
}

export async function pushEndpointHash(endpoint: string) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function getBossRotaAlert(context: OperationContext): Promise<BossRotaAlertState> {
    const userId = owner(context);
    const [row, devices] = await Promise.all([
        queries.getBossRotaAlertRow(context.db, userId),
        queries.countPushSubscriptions(context.db, userId),
    ]);
    return {
        alert: row && {
            league: row.league,
            metric: row.metric,
            thresholdChaos: row.thresholdChaos,
            secondsPerKill: row.secondsPerKill,
            quantities: row.quantities,
            aboveBosses: row.aboveBosses,
            updatedAt: row.rowUpdatedAt.toISOString(),
        },
        devices,
    };
}

export async function saveBossRotaAlert(context: OperationContext, input: BossRotaAlertSettings) {
    const userId = owner(context);
    // A changed rule starts fresh, so bosses already above the new threshold notify at the next check.
    await queries.upsertBossRotaAlertRow(context.db, { userId, ...input, aboveBosses: [] });
    return getBossRotaAlert(context);
}

export async function deleteBossRotaAlert(context: OperationContext) {
    await queries.deleteBossRotaAlertRow(context.db, owner(context));
    return { ok: true as const };
}

export async function subscribePush(context: OperationContext, subscription: WebPushSubscription) {
    const userId = owner(context);
    await queries.upsertPushSubscriptionRow(context.db, {
        id: crypto.randomUUID(),
        userId,
        endpointHash: await pushEndpointHash(subscription.endpoint),
        endpoint: subscription.endpoint,
        p256dh: subscription.keys.p256dh,
        auth: subscription.keys.auth,
    });
    return getBossRotaAlert(context);
}

export async function unsubscribePush(context: OperationContext, endpoint: string) {
    const userId = owner(context);
    const row = await queries.getPushSubscriptionByHash(
        context.db,
        await pushEndpointHash(endpoint),
    );
    if (row?.userId === userId) await queries.deletePushSubscriptionRows(context.db, [row.id]);
    return getBossRotaAlert(context);
}
