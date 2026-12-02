import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { json, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { DB_TABLE_PREFIX } from "~/const";
import { timestampCols } from "~/db/helpers/schema";
import type { WatchLists } from "~/schemas/watch-lists";

/** Each account's market watch lists, as one document edited under a row lock. */
export const tMarketWatchList = mysqlTable(`${DB_TABLE_PREFIX}market_watch_list`, {
    userId: varchar({ length: 36 }).primaryKey(),
    lists: json().$type<WatchLists>().notNull(),
    rowCreatedAt: timestampCols.rowCreatedAt,
    rowUpdatedAt: timestampCols.rowUpdatedAt,
    rowDeletedAt: timestampCols.rowDeletedAt,
});
export type TMarketWatchListS = InferSelectModel<typeof tMarketWatchList>;
export type TMarketWatchListI = InferInsertModel<typeof tMarketWatchList>;
