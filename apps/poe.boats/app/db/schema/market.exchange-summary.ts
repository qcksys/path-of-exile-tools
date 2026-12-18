import { bigint, json, mysqlTable, primaryKey, varchar } from "drizzle-orm/mysql-core";
import { DB_TABLE_PREFIX } from "~/const";
import type { MarketExchangeListRow } from "~/lib/market-exchange";
import type { OrbRates } from "~/lib/poe2-orb-rates";

export const tMarketExchangeSummary = mysqlTable(
    `${DB_TABLE_PREFIX}market_exchange_summary`,
    {
        realm: varchar({ length: 10 }).notNull(),
        league: varchar({ length: 100 }).notNull(),
        category: varchar({ length: 100 }).notNull(),
        hour: bigint({ mode: "number" }).notNull(),
        revision: varchar({ length: 128 }).notNull(),
        payload: json().$type<{ rows: MarketExchangeListRow[]; orbRates: OrbRates }>().notNull(),
    },
    (table) => [primaryKey({ columns: [table.realm, table.league, table.category] })],
);
