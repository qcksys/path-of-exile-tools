import type { InferInsertModel, InferSelectModel } from "drizzle-orm";
import { char, index, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import { DB_TABLE_PREFIX } from "~/const";
import { timestampCols } from "~/db/helpers/schema";

export const tPushSubscription = mysqlTable(
    `${DB_TABLE_PREFIX}push_subscription`,
    {
        id: varchar({ length: 36 }).primaryKey(),
        userId: varchar({ length: 36 }).notNull(),
        // Endpoints can exceed an indexable varchar, so uniqueness uses their SHA-256.
        endpointHash: char({ length: 64 }).notNull(),
        endpoint: text().notNull(),
        p256dh: varchar({ length: 200 }).notNull(),
        auth: varchar({ length: 100 }).notNull(),
        rowCreatedAt: timestampCols.rowCreatedAt,
        rowUpdatedAt: timestampCols.rowUpdatedAt,
    },
    (table) => [
        uniqueIndex("uq_push_subscription_endpoint").on(table.endpointHash),
        index("idx_push_subscription_user").on(table.userId),
    ],
);
export type TPushSubscriptionS = InferSelectModel<typeof tPushSubscription>;
export type TPushSubscriptionI = InferInsertModel<typeof tPushSubscription>;
