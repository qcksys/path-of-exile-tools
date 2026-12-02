import type { TDatabase } from "~/db/client";
import {
    deletePushSubscriptionRows,
    listBossRotaAlertRows,
    listPushSubscriptionRows,
    setBossRotaAlertAbove,
} from "~/db/queries/boss-rota-alerts.queries";
import type { TPushSubscriptionS } from "~/db/schema/notifications.push-subscription";
import { bossAlertMessage, evaluateBossRotaAlert } from "~/lib/boss-rota-alerts";
import { sendWebPush, type WebPushConfig } from "~/lib/web-push.server";
import { type BossRotaResult, bossRotaInputSchema } from "~/schemas/boss-rota";
import { loadBossRota } from "~/services/boss-rota.server";
import { logger } from "~/services/logger";

interface Dependencies {
    load: (
        db: TDatabase,
        league: string,
        quantities: Record<string, number>,
    ) => Promise<BossRotaResult>;
    send: typeof sendWebPush;
}
const defaults: Dependencies = {
    load: (db, league, quantities) =>
        loadBossRota(db, bossRotaInputSchema.parse({ league, ...quantities })),
    send: sendWebPush,
};

export async function checkBossRotaAlerts(
    db: TDatabase,
    config: WebPushConfig,
    { load, send }: Dependencies = defaults,
) {
    const alerts = await listBossRotaAlertRows(db);
    const subscriptions = new Map<string, TPushSubscriptionS[]>();
    for (const row of await listPushSubscriptionRows(
        db,
        alerts.map((alert) => alert.userId),
    )) {
        subscriptions.set(row.userId, [...(subscriptions.get(row.userId) ?? []), row]);
    }
    const results = new Map<string, Promise<BossRotaResult>>();
    const gone = new Set<string>();
    let notified = 0;
    for (const alert of alerts) {
        try {
            const quantities = Object.fromEntries(
                Object.entries(alert.quantities).sort(([a], [b]) => a.localeCompare(b)),
            ) as Record<string, number>;
            const key = JSON.stringify([alert.league, quantities]);
            let pending = results.get(key);
            if (!pending) {
                pending = load(db, alert.league, quantities);
                results.set(key, pending);
            }
            const result = await pending;
            if (result.league !== alert.league || !result.encounters.length) continue;
            const { above, crossed } = evaluateBossRotaAlert(
                result.encounters,
                alert,
                alert.aboveBosses,
            );
            let delivered = false;
            if (crossed.length) {
                const message = bossAlertMessage(alert, crossed);
                for (const subscription of subscriptions.get(alert.userId) ?? []) {
                    if (gone.has(subscription.id)) continue;
                    const outcome = await send(
                        config,
                        {
                            endpoint: subscription.endpoint,
                            keys: { p256dh: subscription.p256dh, auth: subscription.auth },
                        },
                        message,
                        "boss-rota",
                    ).catch(() => "failed" as const);
                    if (outcome === "gone") gone.add(subscription.id);
                    delivered ||= outcome === "sent";
                }
                if (delivered) notified++;
            }
            // Undelivered crossings stay unrecorded so they notify once a browser can receive them.
            const stored = delivered ? above : above.filter((id) => alert.aboveBosses.includes(id));
            if (
                stored.length !== alert.aboveBosses.length ||
                stored.some((id) => !alert.aboveBosses.includes(id))
            )
                await setBossRotaAlertAbove(db, alert.userId, stored);
        } catch (error) {
            logger.error(
                { source: "boss-rota-alerts", league: alert.league, error: String(error) },
                "Boss rota alert check failed",
            );
        }
    }
    await deletePushSubscriptionRows(db, [...gone]);
    return { alerts: alerts.length, notified, expiredSubscriptions: gone.size };
}
