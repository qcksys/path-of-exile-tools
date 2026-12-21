import { fileURLToPath } from "node:url";
import { marketClusterBases, marketClusterValue } from "@poe-tools/market";
import { MySqlContainer } from "@testcontainers/mysql";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createConnection } from "mysql2/promise";
import type { TDatabase } from "../../app/db/client";
import { upsertStashCurrencyHourly } from "../../app/db/queries/stash-ingest.queries";
import { writeStashUniqueHourly } from "../../app/db/queries/stash-market.queries";
import { refreshStashRollups } from "../../app/db/queries/stash-rollups.queries";
import type { TStashUniqueHourlyI } from "../../app/db/schema/stash.unique-hourly";
import { marketFixture } from "../market-fixtures";

const container = await new MySqlContainer("mysql:8.4").withDatabase("market_browser_test").start();
const connection = await createConnection(container.getConnectionUri());
const db = drizzle({ client: connection });
await migrate(db, {
    migrationsFolder: fileURLToPath(new URL("../../app/db/migrations", import.meta.url)),
});
const insertMarket = (rows: TStashUniqueHourlyI[]) =>
    writeStashUniqueHourly(db as unknown as TDatabase, "poe1", rows);
// The market shows merchant tab listings only.
const row = { ...marketFixture().rows[0]!, tab: "merchant" as const };
const large = marketClusterBases().find(({ baseType }) => baseType === "Large Cluster Jewel")!;
await insertMarket([
    row,
    { ...row, identified: false },
    { ...row, corrupted: true },
    ...Array.from({ length: 55 }, (_, index) => ({
        ...row,
        itemKey: `Boots ${String(index).padStart(2, "0")}`,
        name: `Boots ${String(index).padStart(2, "0")}`,
        prices: { divine: { count: 5, min: index + 3, median: index + 3, max: index + 3 } },
    })),
    { ...row, itemKey: "Headhunter", name: "Headhunter", baseType: "Leather Belt" },
    { ...row, itemKey: "Divine Orb", name: "", baseType: "Divine Orb", frameType: 5 },
    { ...row, itemKey: "Jagged Fossil", name: "", baseType: "Jagged Fossil", frameType: 5 },
    ...large.skills.flatMap(({ label }) =>
        large.bands.flatMap((band) =>
            Array.from({ length: large.maxPassives - large.minPassives + 1 }, (_, index) => ({
                ...row,
                itemKey: large.baseType,
                name: null,
                baseType: large.baseType,
                frameType: 2,
                signatureKind: "base",
                signatureValue: marketClusterValue(label, large.minPassives + index, band),
            })),
        ),
    ),
    ...["ilvl 86+ · 6 links", "ilvl 84–85 · 1–5 links"].map((signatureValue) => ({
        ...row,
        itemKey: "Twilight Regalia",
        name: null,
        baseType: "Twilight Regalia",
        frameType: 2,
        signatureKind: "base",
        signatureValue,
    })),
]);
// Exchange pages read hours up to now, so these leagues trade recently, apart from the fixed hour
// of the stash rows.
const latestHour = Math.floor(Date.now() / 3_600_000) * 3600 - 3600;
const wisdom = "Metadata/Items/Currency/CurrencyIdentification";
const chaos = "Metadata/Items/Currency/CurrencyRerollRare";
await upsertStashCurrencyHourly(
    db as unknown as TDatabase,
    ["Exchange One", "Exchange Two"].flatMap((league) =>
        Array.from({ length: 72 }, (_, index) => ({
            realm: "pc",
            league,
            marketId: `${wisdom}|${chaos}`,
            hour: latestHour - index * 3600,
            volumeTraded: { [wisdom]: 400 + index, [chaos]: 40 + index },
            lowestRatio: null,
            highestRatio: null,
            lowestStock: null,
            highestStock: null,
        })),
    ),
);
// Exchange items are priced in divines, so each hour's chaos pairs need the Divine Orb market.
const divine = "Metadata/Items/Currency/CurrencyModValues";
await upsertStashCurrencyHourly(
    db as unknown as TDatabase,
    ["Exchange One", "Exchange Two"].flatMap((league) =>
        Array.from({ length: 72 }, (_, index) => ({
            realm: "pc",
            league,
            marketId: `${divine}|${chaos}`,
            hour: latestHour - index * 3600,
            volumeTraded: { [divine]: 10, [chaos]: 2000 },
        })),
    ),
);
const portal = "Metadata/Items/Currency/CurrencyPortal";
const exalted = "Metadata/Items/Currency/CurrencyAddModToRare";
const doctor = "Metadata/Items/DivinationCards/DivinationCardTheDoctor";
await upsertStashCurrencyHourly(db as unknown as TDatabase, [
    {
        realm: "pc",
        league: "Exchange One",
        marketId: `${doctor}|${chaos}`,
        hour: latestHour,
        volumeTraded: { [doctor]: 2, [chaos]: 100 },
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    },
    {
        realm: "poe2",
        league: "Exchange Two",
        marketId: `${chaos}|${exalted}`,
        hour: latestHour,
        volumeTraded: { [chaos]: 20, [exalted]: 40 },
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    },
    {
        realm: "pc",
        league: "Exchange One",
        marketId: `${portal}|${chaos}`,
        hour: latestHour,
        volumeTraded: { [portal]: 100, [chaos]: 100 },
        lowestRatio: null,
        highestRatio: null,
        lowestStock: null,
        highestStock: null,
    },
]);
const annul = "Metadata/Items/Currency/CurrencyRemoveMod";
const fracture = "Metadata/Items/Currency/CurrencyFractureRare";
const perfect = "Metadata/Items/Currency/CurrencyAddSkillGemSocket5";
await upsertStashCurrencyHourly(
    db as unknown as TDatabase,
    Array.from({ length: 24 }, (_, i) => {
        const trade = (item: string, units: number, quote: string, cost: number) => ({
            league: "Price Check",
            realm: "poe2",
            marketId: `${item}|${quote}`,
            hour: latestHour - i * 3600,
            volumeTraded: { [item]: units, [quote]: cost },
        });
        return [
            trade(divine, 1000, exalted, 100000),
            trade(chaos, 10000, exalted, 40000),
            trade(annul, 1000, exalted, 17000),
            trade(perfect, 100, exalted, 70 * 100),
            trade(fracture, 10000, exalted, 1800000),
            trade(fracture, 6000, chaos, 240000 - i * 1200),
            trade(fracture, 3500, divine, 6650),
            trade(fracture, 13, annul, 104),
        ];
    }).flat(),
);
for (const realm of ["pc", "poe2"]) {
    await upsertStashCurrencyHourly(
        db as unknown as TDatabase,
        ["Past A", "Past B", "Past C", "Ranked"].flatMap((league, i) =>
            Array.from({ length: 200 }, (_, h) => ({
                realm,
                league,
                marketId: `${chaos}|${divine}`,
                hour: latestHour - (1200 - i * 250 - h) * 3600,
                volumeTraded: { [chaos]: 100, [divine]: 100 + Math.max(0, h - 23) * (i + 1) },
            })),
        ),
    );
}
await refreshStashRollups(db as unknown as TDatabase);
await connection.end();
process.env.PLAYWRIGHT_MARKET_DATABASE_URL = container.getConnectionUri();
for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
        void container.stop();
    });
await import("./server");
