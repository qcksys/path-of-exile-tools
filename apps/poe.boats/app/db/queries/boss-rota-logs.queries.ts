import { and, count, desc, eq } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { type TBossRotaLogI, tBossRotaLog } from "~/db/schema/boss-rota.log";

type Database = Pick<TDatabase, "select" | "insert" | "update" | "delete">;

export function listBossRotaLogRows(db: Database, userId: string, league: string, boss?: string) {
    return db
        .select()
        .from(tBossRotaLog)
        .where(
            and(
                eq(tBossRotaLog.userId, userId),
                eq(tBossRotaLog.league, league),
                boss === undefined ? undefined : eq(tBossRotaLog.boss, boss),
            ),
        )
        .orderBy(desc(tBossRotaLog.startedAt), tBossRotaLog.id);
}
export async function getBossRotaLogRow(db: Database, id: string, lock = false) {
    const query = db.select().from(tBossRotaLog).where(eq(tBossRotaLog.id, id));
    const [row] = await (lock ? query.for("update") : query);
    return row ?? null;
}
export async function countBossRotaLogRows(db: Database, userId: string) {
    const [row] = await db
        .select({ n: count() })
        .from(tBossRotaLog)
        .where(eq(tBossRotaLog.userId, userId));
    return row?.n ?? 0;
}
export async function upsertBossRotaLogRow(db: Database, row: TBossRotaLogI) {
    const { id: _, userId: __, ...set } = row;
    await db.insert(tBossRotaLog).values(row).onDuplicateKeyUpdate({ set });
}
export async function deleteBossRotaLogRow(db: Database, userId: string, id: string) {
    await db
        .delete(tBossRotaLog)
        .where(and(eq(tBossRotaLog.id, id), eq(tBossRotaLog.userId, userId)));
}
