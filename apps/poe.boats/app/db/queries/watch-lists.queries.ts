import { and, eq, isNull } from "drizzle-orm";
import type { TDatabase } from "~/db/client";
import { tMarketWatchList } from "~/db/schema/market.watch-list";
import { EMPTY_WATCH_LISTS } from "~/lib/watch-lists";
import type { WatchLists } from "~/schemas/watch-lists";

export type WatchListDatabase = Pick<TDatabase, "select" | "insert" | "update">;

export async function getWatchListRow(db: WatchListDatabase, userId: string, lock = false) {
    const query = db
        .select()
        .from(tMarketWatchList)
        .where(and(eq(tMarketWatchList.userId, userId), isNull(tMarketWatchList.rowDeletedAt)));
    const [row] = await (lock ? query.for("update") : query);
    return row ?? null;
}

export async function ensureWatchListRow(db: WatchListDatabase, userId: string) {
    await db
        .insert(tMarketWatchList)
        .values({ userId, lists: EMPTY_WATCH_LISTS })
        .onDuplicateKeyUpdate({ set: { userId } });
}

export async function updateWatchListRow(db: WatchListDatabase, userId: string, lists: WatchLists) {
    await db
        .update(tMarketWatchList)
        .set({ lists })
        .where(and(eq(tMarketWatchList.userId, userId), isNull(tMarketWatchList.rowDeletedAt)));
}
