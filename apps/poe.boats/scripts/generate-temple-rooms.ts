import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { digest } from "../../../packages/poe-game-data/src/io.ts";
import { packageDirectory, schemaUrl } from "../../../packages/poe-game-data/src/pipeline.ts";
import { Source } from "../../../packages/poe-game-data/src/source.ts";
import { datSchema, type Row, Tables } from "../../../packages/poe-game-data/src/tables.ts";

const TABLES = ["IncursionRooms", "Mods", "Stats"];
/** The stat by which a room's mods raise Atziri's chance to drop a Soul Core in the Apex. */
const SOUL_CORE_STAT = "map_atziri_soul_core_drop_chance_+%";
const UBER_MODS = "UberMods";

// The PoE 1 data package's build, and the tables its crafting supplement hashed.
const craftingData = z
    .object({ patch: z.string(), source: z.object({ tables: z.record(z.string(), z.string()) }) })
    .parse(
        JSON.parse(
            await readFile(
                new URL("../../../packages/poe-1-data/crafting-data.json", import.meta.url),
                "utf8",
            ),
        ),
    );
const build = craftingData.patch;
const expected = Object.fromEntries(
    TABLES.map((table) => {
        const sha256 = craftingData.source.tables[`Data/${table}.datc64`];
        if (!sha256)
            throw new Error(`packages/poe-1-data/crafting-data.json has no ${table} hash.`);
        return [table, sha256];
    }),
);

const response = await fetch(schemaUrl, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`Schema download failed: ${response.status}`);
const schema = Buffer.from(await response.arrayBuffer());
const definition = datSchema.parse(JSON.parse(schema.toString("utf8")));
// The schema leaves a room's three other mod lists unnamed. Their mod ids mark them HardMode, Uber
// (the temple containing the Cradle of Creation, at area level 84) and HardMode Uber. Name the
// Uber list to read it.
const modLists = definition.tables
    .find((table) => table.name === "IncursionRooms" && table.validFor & 1)
    ?.columns.filter(
        (column) => !column.name && column.array && column.references?.table === "Mods",
    );
if (modLists?.length !== 3)
    throw new Error("IncursionRooms no longer has three unnamed mod lists after Mods.");
modLists[1]!.name = UBER_MODS;

/** The Soul Core chance a room's mods add; every value is fixed. */
function soulCoreChance(mods: Row[]) {
    let chance = 0;
    for (const mod of mods)
        for (let stat = 1; stat <= 6; stat++) {
            if (mod.ref(`StatsKey${stat}`)?.id() !== SOUL_CORE_STAT) continue;
            const min = mod.number(`Stat${stat}Min`);
            if (mod.number(`Stat${stat}Max`) !== min)
                throw new Error(`${mod.id()} rolls a range of ${SOUL_CORE_STAT}.`);
            chance += min;
        }
    return chance;
}

const source = await Source.open(
    "poe1",
    { patch: build },
    join(packageDirectory, ".cache/temple-rooms", build),
    join(packageDirectory, ".cache/bundles"),
);
try {
    const tables = new Tables("poe1", source, definition);
    await tables.load(TABLES);
    for (const table of TABLES)
        if (source.inputs[`Data/${table}.datc64`]?.sha256 !== expected[table])
            throw new Error(
                `${table} differs from the table packages/poe-1-data was extracted from.`,
            );
    const rooms = tables
        .rows("IncursionRooms")
        .filter((row) => row.string("Name"))
        .map((row) => {
            const room = {
                id: row.id(),
                name: row.string("Name"),
                tier: row.number("Tier"),
                description: row.string("Description"),
                soulCoreChance: soulCoreChance(row.refs("Mods")),
            };
            // The market keeps one chance per room, so the Uber temple must not change it.
            if (soulCoreChance(row.refs(UBER_MODS)) !== room.soulCoreChance)
                throw new Error(`${room.id}'s Uber mods change its Soul Core chance.`);
            return room;
        });
    const data = {
        game: "poe1",
        build,
        schemaSha256: digest(schema),
        tables: expected,
        soulCoreStat: SOUL_CORE_STAT,
        rooms,
    };
    await writeFile(
        new URL("../../../packages/poe-market/data/temple-rooms-poe1.json", import.meta.url),
        `${JSON.stringify(data, null, 4)}\n`,
    );
    console.log(JSON.stringify({ build, rooms: rooms.length }));
} finally {
    await source.close();
}
