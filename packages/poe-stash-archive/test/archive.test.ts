import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";
import { packLine } from "../src/codec.ts";
import {
    appendArchiveHour,
    frameName,
    loadManifest,
    readArchive,
    readArchiveLines,
    serializeRecord,
    writeArchive,
} from "../src/index.ts";

let temp: string;
it("encodes reference distances above four GiB without truncating them to 32 bits", () => {
    const db = new DatabaseSync(":memory:");
    try {
        db.exec("CREATE TABLE version(hash BLOB PRIMARY KEY, offset INTEGER)");
        const lookup = db.prepare("SELECT offset FROM version WHERE hash=?");
        const insert = db.prepare("INSERT INTO version VALUES (?,?)");
        const input = Buffer.from('{"items":[{"id":"x"}]}\n');
        expect(packLine(input, 0, lookup, insert)).toEqual(input);
        expect(packLine(input, 2 ** 33, lookup, insert)).toEqual(
            Buffer.concat([
                Buffer.from('{"items":['),
                Buffer.from([0, 128, 128, 128, 128, 32, 10]),
                Buffer.from("]}\n"),
            ]),
        );
    } finally {
        db.close();
    }
});
beforeEach(async () => {
    temp = await mkdtemp(join(tmpdir(), "test-stash-v1-"));
});
afterEach(async () => {
    await rm(temp, { recursive: true, force: true });
});
const start = Date.UTC(2026, 0, 1);
const item = {
    id: "same-id",
    note: '~price 1 chaos 🐈\n\u0000 "items":[{}] \\',
    nested: { sockets: [{ colour: "G" }] },
};
function record(h: number, items: object[], cursor: string | null = null) {
    return {
        capturedAt: start + h * 3600000,
        cursor,
        // biome-ignore lint/style/useNamingConvention: Matches the upstream page.
        page: { next_change_id: "next", stashes: [{ id: "s", items }] },
    };
}
const hour = (n: number) => new Date(start + n * 3600000).toISOString().slice(0, 13);
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");

it("round trips CLI input and exports exact capture lines to stdout", async () => {
    const run = promisify(execFile);
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
    const first = record(1, [item]);
    const second = serializeRecord(record(2, [item], "previous"));
    const input = join(temp, "records.ndjson");
    await writeFile(input, `${JSON.stringify(first)}\r\n${second}`);
    const write = await run(process.execPath, [
        cli,
        "write",
        join(temp, "cli-output"),
        "--input",
        input,
    ]);
    const manifest = write.stdout.trim();
    const check = await run(process.execPath, [cli, "verify", manifest]);
    expect(JSON.parse(check.stdout)).toEqual({ pages: 2 });
    const read = await run(process.execPath, [cli, "read", manifest]);
    expect(read.stdout).toBe(`${serializeRecord(first)}\n${second}\n`);
}, 30_000);

it("reconstructs each original byte across hours, including repeats, changed versions and unknown fields", async () => {
    const records = [
        record(1, [item, item]),
        record(1, [], "echo"),
        record(3, [{ ...item, note: "higher" }, item], "next"),
    ];
    const lines = records.map(serializeRecord);
    const file = await writeArchive(join(temp, "out"), lines);
    expect(await Array.fromAsync(readArchiveLines(file))).toEqual(lines);
    expect(await Array.fromAsync(readArchive(file))).toEqual(records);
    expect(await Array.fromAsync(readArchiveLines(file, { from: hour(3) }))).toEqual(
        lines.slice(2),
    );
    const { frames } = await loadManifest(file);
    expect(frames.map((f) => f.hour)).toEqual([hour(1), hour(3)]);
    const packed = zstdDecompressSync(await readFile(join(dirname(file), frameName(frames[1]!))));
    expect(packed.includes(Buffer.from(JSON.stringify(item)))).toBe(false);
    expect(packed.includes(0)).toBe(true);
    expect(await readdir(dirname(file))).toHaveLength(4);
});

it("supports local and HTTPS readers with the same immutable manifest and frames", async () => {
    const file = await writeArchive(join(temp, "out"), [record(1, [item]), record(2, [item])]);
    const files: string[] = [];
    const client: typeof fetch = async (url) => {
        const path = new URL(String(url)).pathname;
        files.push(path);
        return new Response(new Uint8Array(await readFile(join(dirname(file), basename(path)))));
    };
    expect(
        await Array.fromAsync(
            readArchive("https://archives.example/day/02.stash-v1.json", {
                fetch: client,
                from: hour(2),
            }),
        ),
    ).toEqual([record(2, [item])]);
    expect(files).toHaveLength(3);
    expect(files.every((name) => name.startsWith("/day/"))).toBe(true);
    await expect(
        Array.fromAsync(
            readArchive("https://archives.example/missing", {
                fetch: async () => new Response(null, { status: 404 }),
            }),
        ),
    ).rejects.toThrow("404");
});

it("reads legacy sealed NDJSON-zstd hours and checks every captured page digest", async () => {
    const file = join(temp, "01.ndjson.zst");
    const lines = [serializeRecord(record(1, [item])), serializeRecord(record(1, []))];
    await writeFile(file, zstdCompressSync(`${lines.join("\n")}\n`));
    expect(await Array.fromAsync(readArchiveLines(file))).toEqual(lines);
    await writeFile(file, zstdCompressSync(`${lines.join("\n").replace("same-id", "changed")}\n`));
    await expect(Array.fromAsync(readArchiveLines(file))).rejects.toThrow("checksum");
});

it("commits completed hours once, rolls back failed input and resets the dictionary at UTC midnight", async () => {
    const stateDir = join(temp, "state"),
        day = join(temp, "first");
    const options = { stateDir, indexDir: join(temp, "index") };
    const a = record(1, [item]);
    const first = await appendArchiveHour(day, hour(1), [a], options);
    expect(await readdir(options.indexDir)).toContain("writer.sqlite");
    expect(await readdir(stateDir)).toEqual(["2026-01-01.packed"]);
    expect(await appendArchiveHour(day, hour(1), [a], options)).toEqual(first);
    await expect(appendArchiveHour(day, hour(1), [record(1, [])], options)).rejects.toThrow(
        "differs",
    );
    async function* fail() {
        yield record(3, [{ id: "new" }]);
        throw new Error("interrupted");
    }
    await expect(appendArchiveHour(day, hour(3), fail(), options)).rejects.toThrow("interrupted");
    const b = record(3, [{ id: "new" }, item]);
    await appendArchiveHour(day, hour(3), [b], options);
    expect(await Array.fromAsync(readArchive(join(day, "03.stash-v1.json")))).toEqual([a, b]);
    const second = join(temp, "second");
    const c = record(24, [item]);
    const m = await appendArchiveHour(second, hour(24), [c], options);
    const raw = zstdDecompressSync(await readFile(join(second, frameName(m.frames[0]!))));
    expect(raw.toString()).toBe(`${serializeRecord(c)}\n`);
    expect(await readdir(stateDir)).not.toContain("2026-01-01.packed");
});

it("rejects damaged dependencies and invalid backward references", async () => {
    const file = await writeArchive(join(temp, "out"), [record(1, [item]), record(2, [item])]);
    const m = await loadManifest(file);
    const last = m.frames.at(-1)!;
    const malformed = Buffer.from([0, 0, 5]);
    const compressed = zstdCompressSync(malformed);
    last.bytes = compressed.length;
    last.packedBytes = malformed.length;
    last.sha256 = sha(compressed);
    await writeFile(join(dirname(file), frameName(last)), compressed);
    await writeFile(file, JSON.stringify(m));
    await expect(Array.fromAsync(readArchiveLines(file, { from: hour(2) }))).rejects.toThrow(
        "reference",
    );
    await writeFile(join(dirname(file), frameName(m.frames[0]!)), Buffer.from("damaged"));
    await expect(Array.fromAsync(readArchiveLines(file, { from: hour(2) }))).rejects.toThrow();
});

it("can resume with only shared files after losing the private writer cache", async () => {
    const directory = join(temp, "day"),
        stateDir = join(temp, "cache");
    await appendArchiveHour(directory, hour(4), [record(4, [item, item])], { stateDir });
    await rm(stateDir, { recursive: true });
    const result = await appendArchiveHour(directory, hour(5), [record(5, [item])], { stateDir });
    const latest = result.frames.at(-1)!;
    const packed = zstdDecompressSync(await readFile(join(directory, frameName(latest))));
    expect(packed.includes(Buffer.from(JSON.stringify(item)))).toBe(false);
    expect(await Array.fromAsync(readArchive(join(directory, "05.stash-v1.json")))).toEqual([
        record(4, [item, item]),
        record(5, [item]),
    ]);
});

it("preserves supplied JSON formatting and rejects bad checksums or unordered days without publishing", async () => {
    const page =
        '{"next_change_id":"x","stashes":[{"items" : [ { "id":"é" }, { "id":"é" } ]}],"unknown":1.00}';
    const line = `{"capturedAt":${start},"cursor":null,"sha256":"${sha(Buffer.from(page))}","page":${page}}`;
    const file = await writeArchive(join(temp, "good"), [line]);
    expect(await Array.fromAsync(readArchiveLines(file))).toEqual([line]);
    await expect(writeArchive(join(temp, "bad"), [line.replace("1.00", "1.0")])).rejects.toThrow(
        "checksum",
    );
    await expect(
        writeArchive(join(temp, "bad"), [record(2, [item]), record(1, [item])]),
    ).rejects.toThrow("ordered");
    expect(await readdir(temp)).toEqual(["good"]);
});
