import { count, eq, inArray } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { type TBossRotaAlertI, tBossRotaAlert } from "~/db/schema/boss-rota.alert";
import {
    type TPushSubscriptionI,
    tPushSubscription,
} from "~/db/schema/notifications.push-subscription";

type Database = Pick<TDatabase, "select" | "insert" | "update" | "delete">;

export async function getBossRotaAlertRow(db: Database, userId: string) {
    const [row] = await db.select().from(tBossRotaAlert).where(eq(tBossRotaAlert.userId, userId));
    return row ?? null;
}
export async function upsertBossRotaAlertRow(db: Database, row: TBossRotaAlertI) {
    const { userId: _, ...set } = row;
    await db.insert(tBossRotaAlert).values(row).onDuplicateKeyUpdate({ set });
}
export async function deleteBossRotaAlertRow(db: Database, userId: string) {
    await db.delete(tBossRotaAlert).where(eq(tBossRotaAlert.userId, userId));
}
export async function listBossRotaAlertRows(db: Database) {
    return db.select().from(tBossRotaAlert);
}
export async function setBossRotaAlertAbove(db: Database, userId: string, aboveBosses: string[]) {
    await db.update(tBossRotaAlert).set({ aboveBosses }).where(eq(tBossRotaAlert.userId, userId));
}

export async function countPushSubscriptions(db: Database, userId: string) {
    const [row] = await db
        .select({ n: count() })
        .from(tPushSubscription)
        .where(eq(tPushSubscription.userId, userId));
    return row?.n ?? 0;
}
export async function getPushSubscriptionByHash(db: Database, endpointHash: string) {
    const [row] = await db
        .select()
        .from(tPushSubscription)
        .where(eq(tPushSubscription.endpointHash, endpointHash));
    return row ?? null;
}
export async function upsertPushSubscriptionRow(db: Database, row: TPushSubscriptionI) {
    await db
        .insert(tPushSubscription)
        .values(row)
        .onDuplicateKeyUpdate({
            set: { userId: row.userId, endpoint: row.endpoint, p256dh: row.p256dh, auth: row.auth },
        });
}
export async function deletePushSubscriptionRows(db: Database, ids: string[]) {
    if (ids.length) await db.delete(tPushSubscription).where(inArray(tPushSubscription.id, ids));
}
export async function listPushSubscriptionRows(db: Database, userIds: string[]) {
    if (!userIds.length) return [];
    return db.select().from(tPushSubscription).where(inArray(tPushSubscription.userId, userIds));
}
