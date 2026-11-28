import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, writeSync } from "node:fs";
import {
    link,
    mkdir,
    mkdtemp,
    open,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    truncate,
    writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { constants, createZstdCompress } from "node:zlib";
import { packLine, unpackLines } from "./codec.ts";
import {
    type ArchiveFrame,
    type ArchiveManifest,
    type ArchiveRecord,
    assertHour,
    frameName,
    inspectLine,
    parseManifest,
    serializeRecord,
    snapshotName,
    utcHour,
} from "./format.ts";
import { expandFrame } from "./io.ts";

export type ArchiveInput = string | ArchiveRecord<unknown>;
type Inputs = Iterable<ArchiveInput> | AsyncIterable<ArchiveInput>;
export interface WriteOptions {
    threads?: number;
    tempDir?: string;
}

async function fileHash(path: string) {
    const h = createHash("sha256");
    for await (const bytes of createReadStream(path)) h.update(bytes);
    return h.digest("hex");
}

async function compress(input: string, output: string, threads: number) {
    if (!Number.isSafeInteger(threads) || threads < 1)
        throw new Error("threads must be a positive integer");
    if (threads > 1) {
        await promisify(execFile)("zstd", [
            "-q",
            "-f",
            "-19",
            "--long=27",
            "--check",
            `-T${threads}`,
            "-o",
            output,
            input,
        ]);
    } else {
        await pipeline(
            createReadStream(input),
            createZstdCompress({
                params: {
                    [constants.ZSTD_c_compressionLevel]: 19,
                    [constants.ZSTD_c_windowLog]: 27,
                    [constants.ZSTD_c_enableLongDistanceMatching]: 1,
                    [constants.ZSTD_c_checksumFlag]: 1,
                },
            }),
            createWriteStream(output),
        );
    }
}

async function syncDirectory(path: string) {
    if (process.platform === "win32") return;
    const dir = await open(path, "r");
    try {
        await dir.sync();
    } finally {
        await dir.close();
    }
}

async function publish(temp: string, target: string) {
    const f = await open(temp, "r+");
    try {
        await f.sync();
    } finally {
        await f.close();
    }
    try {
        await link(temp, target);
    } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        if ((await fileHash(temp)) !== (await fileHash(target)))
            throw new Error(`Conflicting immutable archive file: ${target}`);
    }
    await syncDirectory(dirname(target));
}

function lineOf(input: ArchiveInput) {
    return typeof input === "string" ? input : serializeRecord(input);
}

async function existingFrames(dir: string): Promise<ArchiveFrame[]> {
    const files = (await readdir(dir))
        .filter((name) => /^\d{2}\.stash-v1\.json$/.test(name))
        .sort();
    const last = files.at(-1);
    return last ? parseManifest(await readFile(join(dir, last), "utf8")).frames : [];
}

async function fillHistory(
    dir: string,
    path: string,
    frames: ArchiveFrame[],
    rebuild?: StatementSync,
) {
    let offset = 0;
    for (const frame of frames) {
        await expandFrame(createReadStream(join(dir, frameName(frame))), frame, path, offset);
        if (rebuild) {
            const file = await open(path, "r");
            try {
                for (const _ of unpackLines(file.fd, offset, frame, rebuild)) {
                    /* rebuild the item index from verified literals */
                }
            } finally {
                await file.close();
            }
        }
        offset += frame.packedBytes;
    }
}

/** Append one completed UTC hour. One writable state directory belongs to one archive sequence. */
export async function appendArchiveHour(
    directory: string,
    hour: string,
    inputs: Inputs,
    options: WriteOptions & { stateDir: string; indexDir?: string },
): Promise<ArchiveManifest> {
    assertHour(hour);
    const dir = resolve(directory);
    const state = resolve(options.stateDir);
    const day = hour.slice(0, 10);
    const history = join(state, `${day}.packed`);
    await mkdir(dir, { recursive: true });
    await mkdir(state, { recursive: true });
    const index = options.indexDir ? resolve(options.indexDir) : state;
    if (index !== state) await mkdir(index, { recursive: true });
    const scratch = await mkdtemp(join(dir, ".packing-"));
    let db: DatabaseSync | undefined;
    try {
        db = new DatabaseSync(join(index, "writer.sqlite"));
        db.exec("PRAGMA cache_size=-98304");
        db.exec("BEGIN IMMEDIATE");
        db.exec(
            "CREATE TABLE IF NOT EXISTS version (hash BLOB PRIMARY KEY, offset INTEGER NOT NULL) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS frame (hour TEXT PRIMARY KEY, descriptor TEXT NOT NULL); CREATE TABLE IF NOT EXISTS active (id INTEGER PRIMARY KEY CHECK(id=1), day TEXT, directory TEXT)",
        );
        const active = db.prepare("SELECT day,directory FROM active WHERE id=1").get();
        const remember = db.prepare("INSERT INTO frame VALUES (?,?)");
        if (active?.day !== day) {
            if (active && String(active.day) > day)
                throw new Error("Archive hours must be appended in order");
            db.exec("DELETE FROM version; DELETE FROM frame");
            for (const frame of await existingFrames(dir)) {
                if (!frame.hour.startsWith(`${day}T`))
                    throw new Error("Destination contains another UTC day");
                remember.run(frame.hour, JSON.stringify(frame));
            }
            if (active) {
                const oldDay = String(active.day);
                assertHour(`${oldDay}T00`);
                await rm(join(state, `${oldDay}.packed`), { force: true });
            }
            db.prepare("INSERT OR REPLACE INTO active VALUES(1,?,?)").run(day, dir);
        } else if (active.directory !== dir)
            throw new Error("Writer state belongs to another archive directory");
        const frames = db
            .prepare("SELECT descriptor FROM frame ORDER BY hour")
            .all()
            .map((r) => JSON.parse(String(r.descriptor)) as ArchiveFrame);
        const existing = frames.find((f) => f.hour === hour);
        if (!existing && frames.length && frames.at(-1)!.hour >= hour)
            throw new Error("Archive hours must be appended in order");
        const base = frames.reduce((n, f) => n + f.packedBytes, 0);
        const packedPath = join(scratch, "frame.packed");
        const find = db.prepare("SELECT offset FROM version WHERE hash=?");
        const insert = db.prepare("INSERT INTO version VALUES (?,?)");
        if (base && active?.day !== day)
            await fillHistory(
                dir,
                history,
                frames,
                db.prepare("INSERT OR IGNORE INTO version VALUES (?,?)"),
            );
        let packedBytes = 0;
        let pages = 0;
        let rawBytes = 0;
        const rawHash = createHash("sha256");
        const packedFile = await open(packedPath, "wx");
        try {
            for await (const input of inputs) {
                const line = lineOf(input);
                const { capturedAt, pageJson } = inspectLine(line);
                if (utcHour(capturedAt) !== hour) throw new Error("Page outside archive hour");
                JSON.parse(pageJson);
                const bytes = Buffer.from(`${line}\n`);
                rawHash.update(bytes);
                pages++;
                rawBytes += bytes.length;
                if (existing) continue;
                const packed = packLine(bytes, base + packedBytes, find, insert);
                for (let at = 0; at < packed.length; ) {
                    const n = writeSync(packedFile.fd, packed, at, packed.length - at);
                    if (!n) throw new Error("Short write to packed frame");
                    at += n;
                }
                packedBytes += packed.length;
            }
        } finally {
            await packedFile.close();
        }
        if (!pages) throw new Error("Cannot append an empty hour");
        const rawSha256 = rawHash.digest("hex");
        if (existing) {
            if (
                existing.rawSha256 !== rawSha256 ||
                existing.pages !== pages ||
                existing.rawBytes !== rawBytes ||
                (await fileHash(join(dir, frameName(existing)))) !== existing.sha256
            )
                throw new Error("Existing hour differs from input or its stored checksum");
        } else {
            const stored = await stat(history).catch((e: NodeJS.ErrnoException) => {
                if (e.code !== "ENOENT") throw e;
                return undefined;
            });
            if (base && (!stored || stored.size < base)) await fillHistory(dir, history, frames);
            else if (stored && stored.size > base) await truncate(history, base);
            const compressed = join(scratch, "frame.zst");
            await compress(packedPath, compressed, options.threads ?? 1);
            const frame: ArchiveFrame = {
                hour,
                pages,
                rawBytes,
                rawSha256,
                packedBytes,
                bytes: (await stat(compressed)).size,
                sha256: await fileHash(compressed),
            };
            await expandFrame(createReadStream(compressed), frame, history, base);
            const restored = await open(history, "r+");
            try {
                for (const _line of unpackLines(restored.fd, base, frame)) {
                    /* exhaust the independent decoder and verify the raw hash */
                }
                await restored.sync();
            } finally {
                await restored.close();
            }
            await publish(compressed, join(dir, frameName(frame)));
            remember.run(hour, JSON.stringify(frame));
            frames.push(frame);
        }
        const manifest: ArchiveManifest = {
            format: "poe-stash-v1",
            day,
            frames: frames.filter((f) => f.hour <= hour),
        };
        const snapshot = join(scratch, "snapshot.json");
        await writeFile(snapshot, `${JSON.stringify(manifest)}\n`);
        db.exec("COMMIT");
        await publish(snapshot, join(dir, snapshotName(hour)));
        return manifest;
    } finally {
        db?.close();
        await rm(scratch, { recursive: true, force: true });
    }
}

/** Write an immutable day to a new directory. The returned snapshot opens the entire archive. */
export async function writeArchive(directory: string, records: Inputs, options: WriteOptions = {}) {
    const target = resolve(directory);
    if (
        await stat(target).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== "ENOENT") throw e;
            return undefined;
        })
    )
        throw new Error("Archive destination already exists");
    await mkdir(dirname(target), { recursive: true });
    const stage = await mkdtemp(join(dirname(target), ".stash-day-"));
    const state = await mkdtemp(join(options.tempDir ?? tmpdir(), "poe-stash-write-"));
    async function* lines() {
        for await (const record of records) {
            const line = lineOf(record);
            yield { hour: utcHour(inspectLine(line).capturedAt), line };
        }
    }
    const iterator = lines();
    try {
        let next = await iterator.next();
        if (next.done) throw new Error("Cannot write an empty archive");
        const day = next.value.hour.slice(0, 10);
        let last = "";
        while (!next.done) {
            const hour = next.value.hour;
            if (hour.slice(0, 10) !== day || hour <= last)
                throw new Error("Expected ordered records from one UTC day");
            async function* oneHour() {
                while (!next.done && next.value.hour === hour) {
                    yield next.value.line;
                    next = await iterator.next();
                }
            }
            await appendArchiveHour(stage, hour, oneHour(), { ...options, stateDir: state });
            last = hour;
        }
        await rename(stage, target);
        await syncDirectory(dirname(target));
        return join(target, snapshotName(last));
    } finally {
        await iterator.return(undefined);
        await rm(state, { recursive: true, force: true });
        await rm(stage, { recursive: true, force: true });
    }
}
