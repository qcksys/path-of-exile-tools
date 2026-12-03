import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { datetime, double, index, json, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { DB_TABLE_PREFIX } from "~/const";
import { timestampCols } from "~/db/helpers/schema";
import type { RotaLog } from "~/lib/boss-rota-log";

/** A tracked boss rota on an account: its kills, drop chances, starting prices and drop counts. */
export const tBossRotaLog = mysqlTable(
    `${DB_TABLE_PREFIX}boss_rota_log`,
    {
        id: varchar({ length: 36 }).primaryKey(),
        userId: varchar({ length: 36 }).notNull(),
        league: varchar({ length: 100 }).notNull(),
        boss: varchar({ length: 64 }).notNull(),
        startedAt: datetime({ fsp: 3 }).notNull(),
        divine: double(),
        log: json().$type<RotaLog>().notNull(),
        rowCreatedAt: timestampCols.rowCreatedAt,
        rowUpdatedAt: timestampCols.rowUpdatedAt,
    },
    (table) => [index("idx_boss_rota_log_user").on(table.userId, table.league, table.boss)],
);
export type TBossRotaLogS = InferSelectModel<typeof tBossRotaLog>;
export type TBossRotaLogI = InferInsertModel<typeof tBossRotaLog>;
