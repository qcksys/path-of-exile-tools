import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { digest } from "../../../packages/poe-game-data/src/io.ts";
import { packageDirectory, schemaUrl } from "../../../packages/poe-game-data/src/pipeline.ts";
import { Source } from "../../../packages/poe-game-data/src/source.ts";
import { Tables } from "../../../packages/poe-game-data/src/tables.ts";

const TABLE = "Data/IncursionRooms.datc64";

// The PoE 1 data package's build, and the IncursionRooms table its crafting supplement hashed.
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
const expected = craftingData.source.tables[TABLE];
if (!expected) throw new Error(`packages/poe-1-data/crafting-data.json has no ${TABLE} hash.`);

const response = await fetch(schemaUrl, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`Schema download failed: ${response.status}`);
const schema = Buffer.from(await response.arrayBuffer());

const source = await Source.open(
    "poe1",
    { patch: build },
    join(packageDirectory, ".cache/temple-rooms", build),
    join(packageDirectory, ".cache/bundles"),
);
try {
    const tables = new Tables("poe1", source, JSON.parse(schema.toString("utf8")));
    await tables.load(["IncursionRooms"]);
    if (source.inputs[TABLE]?.sha256 !== expected)
        throw new Error(`${TABLE} differs from the table packages/poe-1-data was extracted from.`);
    const rooms = tables
        .rows("IncursionRooms")
        .map((row) => ({
            id: row.id(),
            name: row.string("Name"),
            tier: row.number("Tier"),
            description: row.string("Description"),
        }))
        .filter((room) => room.name);
    const data = {
        game: "poe1",
        build,
        schemaSha256: digest(schema),
        tables: { IncursionRooms: expected },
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
