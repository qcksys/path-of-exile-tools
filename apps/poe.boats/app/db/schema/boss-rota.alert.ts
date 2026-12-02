import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { double, json, mysqlEnum, mysqlTable, varchar } from "drizzle-orm/mysql-core";
import { DB_TABLE_PREFIX } from "~/const";
import { timestampCols } from "~/db/helpers/schema";
import {
    BOSS_ALERT_METRICS,
    type BossAlertQuantities,
    type BossRotaAlertSettings,
} from "~/schemas/boss-rota-alerts";

export const tBossRotaAlert = mysqlTable(`${DB_TABLE_PREFIX}boss_rota_alert`, {
    userId: varchar({ length: 36 }).primaryKey(),
    league: varchar({ length: 100 }).notNull(),
    metric: mysqlEnum(BOSS_ALERT_METRICS).notNull(),
    thresholdChaos: double().notNull(),
    secondsPerKill: json().$type<BossRotaAlertSettings["secondsPerKill"]>().notNull(),
    quantities: json().$type<BossAlertQuantities>().notNull(),
    aboveBosses: json().$type<string[]>().notNull(),
    rowCreatedAt: timestampCols.rowCreatedAt,
    rowUpdatedAt: timestampCols.rowUpdatedAt,
});
export type TBossRotaAlertS = InferSelectModel<typeof tBossRotaAlert>;
export type TBossRotaAlertI = InferInsertModel<typeof tBossRotaAlert>;
