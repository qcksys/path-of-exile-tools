import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import {
    type FileHandle,
    mkdir,
    open,
    readdir,
    readFile,
    rename,
    rm,
    stat,
    writeFile,
} from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { constants, createZstdCompress, createZstdDecompress } from "node:zlib";
import type { CurrencyExchangeSnapshot, PublicStashPage } from "@poe-tools/api-client";
import { frameName, parseManifest, serializeRecord, snapshotName } from "@qcksys/poe-stash-archive";

/**
 * Every fetched psapi page, unfiltered, as one NDJSON line per page:
 * `{"capturedAt":<ms>,"cursor":<requested id>,"sha256":<of page JSON>,"page":<page>}`.
 * Lines append to `spool/<hour>.ndjson`; each finished UTC hour is sealed into
 * `<YYYY>/<MM>/<DD>/<HH>.ndjson.zst` with a `.json` manifest, then uploaded to B2.
 * Exchange digests use the same format in the `cxapi` subdirectory, with the digest's hour as the
 * cursor and the digest as the page.
 */

export interface B2Options {
    keyId: string;
    applicationKey: string;
    bucketName: string;
    /** Prepended to each file's path below the archive directory. */
    prefix: string;
}

export interface RawArchiveOptions {
    dir: string;
    b2?: B2Options;
    /** Above 1, hours are sealed by the `zstd` command on this many threads; otherwise by Node on one. */
    sealThreads?: number;
    b2Format?: "stash-v1";
    dedupWorkDir?: string;
}

export interface RawManifest {
    hour: string;
    pages: number;
    rawBytes: number;
    rawSha256?: string;
    bytes: number;
    sha256: string;
    sha1: string;
    firstCapturedAt: number;
    lastCapturedAt: number;
    firstCursor: string | null;
    lastCursor: string | null;
    b2?: {
        fileName: string;
        fileId: string;
        uploadedAt: number;
        bucket?: string;
        format?: "stash-v1";
    };
    pendingFrame?: { bucket: string; fileName: string; fileId: string };
}

export interface RawRecord {
    capturedAt: number;
    cursor: string | null;
    page: PublicStashPage;
}

/**
 * How far a database has read the raw archive: bytes into one hour's uncompressed NDJSON, which a
 * spool and its sealed file share, and the capture time of the last page read.
 */
export interface RawPosition {
    hour: string;
    offset: number;
    capturedAt: number;
}

export class RawArchiveError extends Error {}

/** `stream_cursor` row holding the database's `RawPosition`. */
export const RAW_POSITION_STREAM = "psapi-raw";

const SPOOL = "spool";
const EXCHANGE_DIR = "cxapi";
const PAGE_FIELD = ',"page":';
// Level 19 with a 128 MB window measured within 3% of a 2 GB window, and default decoders
// accept a 128 MB window without extra flags.
const ZSTD_PARAMS = {
    [constants.ZSTD_c_compressionLevel]: 19,
    [constants.ZSTD_c_enableLongDistanceMatching]: 1,
    [constants.ZSTD_c_windowLog]: 27,
    [constants.ZSTD_c_checksumFlag]: 1,
};
const execFileAsync = promisify(execFile);

/** Raw archiving is off unless `PS_RAW_ARCHIVE_DIR` is set; B2 upload is off unless `B2_KEY_ID` is. */
export function rawArchiveSettings(env = process.env): RawArchiveOptions | undefined {
    if (!env.PS_RAW_ARCHIVE_DIR) return undefined;
    const threads = env.PS_RAW_SEAL_THREADS ? Number(env.PS_RAW_SEAL_THREADS) : undefined;
    if (threads !== undefined && !(Number.isSafeInteger(threads) && threads >= 1))
        throw new Error("PS_RAW_SEAL_THREADS must be a positive integer.");
    const format = env.PS_RAW_B2_FORMAT;
    if (format && format !== "ndjson-zstd" && format !== "stash-v1")
        throw new Error("Unknown PS_RAW_B2_FORMAT");
    const local: RawArchiveOptions = {
        dir: env.PS_RAW_ARCHIVE_DIR,
        ...(threads ? { sealThreads: threads } : {}),
        ...(format === "stash-v1" && { b2Format: format }),
        ...(env.PS_RAW_DEDUP_WORK_DIR && { dedupWorkDir: env.PS_RAW_DEDUP_WORK_DIR }),
    };
    if (!env.B2_KEY_ID) return local;
    if (!env.B2_APPLICATION_KEY || !env.B2_BUCKET)
        throw new Error("B2_KEY_ID needs B2_APPLICATION_KEY and B2_BUCKET.");
    return {
        ...local,
        b2: {
            keyId: env.B2_KEY_ID,
            applicationKey: env.B2_APPLICATION_KEY,
            bucketName: env.B2_BUCKET,
            prefix: env.B2_PREFIX ?? "",
        },
    };
}

/** The exchange digest archive: a subdirectory of the raw archive, uploaded below its prefix. */
export function exchangeArchiveOptions(raw: RawArchiveOptions): RawArchiveOptions {
    return {
        dir: join(raw.dir, EXCHANGE_DIR),
        ...(raw.b2 && { b2: { ...raw.b2, prefix: `${raw.b2.prefix}${EXCHANGE_DIR}/` } }),
    };
}

const hourKey = (millis: number) => new Date(millis).toISOString().slice(0, 13);
const digest = (algorithm: string, data: string | Uint8Array) =>
    createHash(algorithm).update(data).digest("hex");

function sealedPath(dir: string, hour: string) {
    const [date, hh] = hour.split("T");
    const [year, month, day] = date!.split("-");
    return join(dir, year!, month!, day!, `${hh}.ndjson.zst`);
}

/** Bytes of the file up to and including its last newline. */
async function completeBytes(fh: FileHandle) {
    const { size } = await fh.stat();
    const chunk = Buffer.alloc(64 * 1024);
    let end = size;
    while (end > 0) {
        const start = Math.max(0, end - chunk.length);
        await fh.read(chunk, 0, end - start, start);
        const newline = chunk.subarray(0, end - start).lastIndexOf(0x0a);
        if (newline >= 0) return start + newline + 1;
        end = start;
    }
    return 0;
}

const openExisting = (path: string, flags: string) =>
    open(path, flags).catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return undefined;
        throw error;
    });

/** Cuts a line left unfinished by a crash, so the next append starts on a clean line. */
async function trimPartialLine(path: string) {
    const fh = await openExisting(path, "r+");
    if (!fh) return;
    try {
        const { size } = await fh.stat();
        const complete = await completeBytes(fh);
        if (complete < size) await fh.truncate(complete);
    } finally {
        await fh.close();
    }
}

/** Appends one fetched page and syncs it to disk before returning. */
export function appendRawPage(
    dir: string,
    entry: { capturedAt: number; cursor?: string; page: PublicStashPage },
) {
    return appendRecord(dir, entry.capturedAt, entry.cursor ?? null, entry.page);
}

/** Appends one fetched exchange digest to the archive `exchangeArchiveOptions` names. */
export function appendExchangeDigest(
    dir: string,
    entry: { capturedAt: number; hour: number; digest: CurrencyExchangeSnapshot },
) {
    return appendRecord(dir, entry.capturedAt, String(entry.hour), entry.digest);
}

/** One archive line, without its newline. */
export function rawLine(capturedAt: number, cursor: string | null, page: object) {
    return serializeRecord({ capturedAt, cursor, page });
}

async function appendRecord(dir: string, capturedAt: number, cursor: string | null, page: object) {
    const path = join(dir, SPOOL, `${hourKey(capturedAt)}.ndjson`);
    await mkdir(dirname(path), { recursive: true });
    await trimPartialLine(path);
    const fh = await open(path, "a");
    try {
        await fh.write(`${rawLine(capturedAt, cursor, page)}\n`);
        await fh.datasync();
    } finally {
        await fh.close();
    }
}

/**
 * Appends archive lines that another capture process wrote (a fallback's segment) to the spool,
 * checking each page. The pages must not go back past what is already archived, so a reader that
 * has moved to a later hour cannot miss them, and an hour already sealed cannot be added to.
 */
export async function appendRawLines(dir: string, lines: AsyncIterable<string>) {
    let floor = (await rawHours(dir)).at(-1) ?? "";
    let hour: string | undefined;
    let fh: FileHandle | undefined;
    let pages = 0;
    const finish = async () => {
        if (!fh) return;
        const done = fh;
        fh = undefined;
        try {
            await done.datasync();
        } finally {
            await done.close();
        }
    };
    try {
        for await (const line of lines) {
            const { header } = parseRawLine("an imported segment", line, pages + 1);
            const lineHour = hourKey(header.capturedAt);
            if (lineHour !== hour) {
                if (lineHour < floor)
                    throw new RawArchiveError(
                        `An imported page from ${lineHour} is older than the archived ${floor}.`,
                    );
                await finish();
                if (await stat(`${sealedPath(dir, lineHour)}.json`).catch(() => undefined))
                    throw new RawArchiveError(
                        `${lineHour} is already sealed; its imported pages cannot be added.`,
                    );
                const path = join(dir, SPOOL, `${lineHour}.ndjson`);
                await mkdir(dirname(path), { recursive: true });
                await trimPartialLine(path);
                fh = await open(path, "a");
                hour = lineHour;
                floor = lineHour;
            }
            await fh!.write(`${line}\n`);
            pages++;
        }
    } finally {
        await finish();
    }
    return pages;
}

/** The lines of zstd-compressed archive data, such as a fallback's segment. */
export const zstdLines = (compressed: AsyncIterable<Buffer> | Iterable<Buffer>) =>
    streamLines(Readable.from(compressed).pipe(createZstdDecompress()));

/** How many hours have a spool, that is, are not sealed yet. */
export async function spooledHourCount(dir: string) {
    const names = await readdir(join(dir, SPOOL)).catch(() => [] as string[]);
    return names.filter((name) => name.endsWith(".ndjson")).length;
}

async function fileDigests(path: string) {
    const sha256 = createHash("sha256");
    const sha1 = createHash("sha1");
    for await (const chunk of createReadStream(path)) {
        sha256.update(chunk);
        sha1.update(chunk);
    }
    return { sha256: sha256.digest("hex"), sha1: sha1.digest("hex") };
}

interface RawLineHeader {
    capturedAt: number;
    cursor: string | null;
    sha256: string;
}

function parseRawLine(path: string, line: string, record: number | string) {
    const split = line.indexOf(PAGE_FIELD);
    if (split < 0 || !line.endsWith("}"))
        throw new RawArchiveError(`${path} record ${record} is malformed.`);
    const header = JSON.parse(`${line.slice(0, split)}}`) as RawLineHeader;
    const pageJson = line.slice(split + PAGE_FIELD.length, -1);
    if (digest("sha256", pageJson) !== header.sha256)
        throw new RawArchiveError(`${path} record ${record} does not match its checksum.`);
    return { header, pageJson };
}

/**
 * Yields each complete line, reading only as lines are taken; an unfinished last line is dropped.
 * readline instead reads up to 1,024 lines ahead, gigabytes when pages are several megabytes.
 */
async function* streamLines(chunks: AsyncIterable<Buffer>) {
    let partial: Buffer[] = [];
    for await (const chunk of chunks) {
        let from = 0;
        for (let newline = chunk.indexOf(0x0a); newline >= 0; newline = chunk.indexOf(0x0a, from)) {
            yield Buffer.concat([...partial, chunk.subarray(from, newline)]).toString();
            partial = [];
            from = newline + 1;
        }
        if (from < chunk.length) partial.push(chunk.subarray(from));
    }
}

/**
 * Streams one sealed hour's records, checking each page against its recorded SHA-256. With a
 * manifest, the whole file's SHA-256 is checked first, so a damaged file yields no records.
 */
async function* readRawFile(path: string, manifest?: RawManifest) {
    if (manifest && (await fileDigests(path)).sha256 !== manifest.sha256)
        throw new RawArchiveError(`${path} does not match its manifest checksum.`);
    let pages = 0;
    for await (const line of streamLines(createReadStream(path).pipe(createZstdDecompress()))) {
        const { header, pageJson } = parseRawLine(path, line, pages + 1);
        pages++;
        yield { line, header, pageJson };
    }
    if (manifest && pages !== manifest.pages)
        throw new RawArchiveError(
            `${path} has ${pages} records; its manifest lists ${manifest.pages}.`,
        );
}

async function syncDirectory(path: string) {
    // Windows cannot open a directory for fsync; renames there are durable without it.
    if (process.platform === "win32") return;
    const fh = await open(path, "r");
    try {
        await fh.sync();
    } finally {
        await fh.close();
    }
}

async function writeManifest(path: string, manifest: RawManifest) {
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
        await writeFile(temp, `${JSON.stringify(manifest, null, 2)}\n`);
        await rename(temp, path);
    } finally {
        await rm(temp, { force: true });
    }
}

/**
 * Compresses with `ZSTD_PARAMS`. On one thread, an hour of league-start pages takes over an hour.
 * Node's zstd stream crashed with worker threads (ERR_STREAM_PUSH_AFTER_EOF), so threads use
 * the `zstd` command with the same settings, which writes the same single frame.
 */
async function compressHour(spool: string, temp: string, threads: number) {
    if (threads > 1) {
        await execFileAsync("zstd", [
            "-q",
            "-f",
            "-19",
            "--long=27",
            "--check",
            `-T${threads}`,
            "-o",
            temp,
            spool,
        ]);
        return;
    }
    await pipeline(
        createReadStream(spool),
        createZstdCompress({ params: ZSTD_PARAMS }),
        createWriteStream(temp),
    );
}

async function sealHour(dir: string, hour: string, threads: number): Promise<RawManifest> {
    const spool = join(dir, SPOOL, `${hour}.ndjson`);
    const target = sealedPath(dir, hour);
    if (await stat(`${target}.json`).catch(() => undefined))
        throw new RawArchiveError(`${hour} is already sealed; its spool stays at ${spool}.`);
    await trimPartialLine(spool);
    await mkdir(dirname(target), { recursive: true });
    const temp = `${target}.tmp`;
    await compressHour(spool, temp, threads);

    // Decompress what was written and compare it with the spool before the spool is removed.
    const expected = createHash("sha256");
    for await (const chunk of createReadStream(spool)) expected.update(chunk);
    const actual = createHash("sha256");
    let manifest: Omit<RawManifest, "bytes" | "sha256" | "sha1"> | undefined;
    for await (const { line, header } of readRawFile(temp)) {
        actual.update(`${line}\n`);
        manifest = manifest
            ? {
                  ...manifest,
                  pages: manifest.pages + 1,
                  rawBytes: manifest.rawBytes + Buffer.byteLength(line) + 1,
                  lastCapturedAt: header.capturedAt,
                  lastCursor: header.cursor,
              }
            : {
                  hour,
                  pages: 1,
                  rawBytes: Buffer.byteLength(line) + 1,
                  firstCapturedAt: header.capturedAt,
                  lastCapturedAt: header.capturedAt,
                  firstCursor: header.cursor,
                  lastCursor: header.cursor,
              };
    }
    const rawSha256 = expected.digest("hex");
    if (!manifest || actual.digest("hex") !== rawSha256) {
        await rm(temp, { force: true });
        throw new RawArchiveError(`${hour} did not decompress to its spool; the spool is kept.`);
    }
    // Windows refuses fsync on a read-only handle.
    const fh = await open(temp, "r+");
    try {
        await fh.sync();
    } finally {
        await fh.close();
    }
    const sealed: RawManifest = {
        ...manifest,
        rawSha256,
        bytes: (await stat(temp)).size,
        ...(await fileDigests(temp)),
    };
    await rename(temp, target);
    await writeManifest(`${target}.json`, sealed);
    await syncDirectory(dirname(target));
    await rm(spool);
    return sealed;
}

/**
 * Seals every spooled hour before the current UTC hour; see `RawArchiveOptions.sealThreads`.
 * With `keepLatest`, the latest spooled hour stays open too: another capture process's pages may
 * still be added to it.
 */
export async function sealRawHours(
    dir: string,
    now = Date.now(),
    threads = 1,
    options: { keepLatest?: boolean } = {},
): Promise<RawManifest[]> {
    const current = hourKey(now);
    const spooled = (await readdir(join(dir, SPOOL)).catch(() => [] as string[]))
        .filter((name) => name.endsWith(".ndjson"))
        .map((name) => name.slice(0, -".ndjson".length))
        .sort();
    if (options.keepLatest) spooled.pop();
    const hours = spooled.filter((hour) => hour < current);
    const sealed: RawManifest[] = [];
    for (const hour of hours) sealed.push(await sealHour(dir, hour, threads));
    return sealed;
}

/** Sealed hours directly below `dir`; the exchange archive's subdirectory is not one of them. */
async function sealedHours(dir: string) {
    const names = await readdir(dir, { recursive: true }).catch(() => [] as string[]);
    return names
        .filter((name) => /^\d{4}[\\/]\d{2}[\\/]\d{2}[\\/]\d{2}\.ndjson\.zst\.json$/.test(name))
        .map((name) => join(dir, name.slice(0, -".json".length)))
        .sort();
}

const readManifest = async (file: string) =>
    JSON.parse(await readFile(`${file}.json`, "utf8")) as RawManifest;

export async function* sealedRawLines(file: string) {
    for await (const { line } of readRawFile(file, await readManifest(file))) yield line;
}

async function missingUploadedHour(file: string, manifest: RawManifest) {
    if (!manifest.b2) return;
    try {
        await stat(file);
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        return new RawArchiveError(
            `Restore the archived hour ${manifest.hour} from B2 ${manifest.b2.fileName} before replaying it.`,
        );
    }
}

/** Replays sealed hours in order; `from` and `to` are inclusive UTC hours (`YYYY-MM-DDTHH`). */
export async function* replayRawArchive(
    dir: string,
    range: { from?: string; to?: string } = {},
): AsyncGenerator<RawRecord> {
    for (const file of await sealedHours(dir)) {
        const manifest = await readManifest(file);
        if ((range.from && manifest.hour < range.from) || (range.to && manifest.hour > range.to))
            continue;
        const missing = await missingUploadedHour(file, manifest);
        if (missing) {
            if (range.from || range.to) throw missing;
            continue;
        }
        for await (const { header, pageJson } of readRawFile(file, manifest))
            yield {
                capturedAt: header.capturedAt,
                cursor: header.cursor,
                page: JSON.parse(pageJson) as PublicStashPage,
            };
    }
}

/** Hours with a spool or a sealed file, sorted. */
async function rawHours(dir: string) {
    const spooled = (await readdir(join(dir, SPOOL)).catch(() => [] as string[]))
        .filter((name) => name.endsWith(".ndjson"))
        .map((name) => name.slice(0, -".ndjson".length));
    const sealed = (await sealedHours(dir)).flatMap((file) => {
        const match = /(\d{4})[\\/](\d{2})[\\/](\d{2})[\\/](\d{2})\.ndjson\.zst$/.exec(file);
        return match ? [`${match[1]}-${match[2]}-${match[3]}T${match[4]}`] : [];
    });
    return [...new Set([...spooled, ...sealed])].sort();
}

/** The end of everything archived so far, without its unfinished last line. */
export async function rawEndPosition(dir: string): Promise<Omit<RawPosition, "capturedAt">> {
    const hour = (await rawHours(dir)).at(-1);
    if (!hour) return { hour: "", offset: 0 };
    const fh = await openExisting(join(dir, SPOOL, `${hour}.ndjson`), "r");
    if (!fh) return { hour, offset: (await readManifest(sealedPath(dir, hour))).rawBytes };
    try {
        return { hour, offset: await completeBytes(fh) };
    } finally {
        await fh.close();
    }
}

/** Yields the complete lines of a file being appended to, from a byte offset. */
const spoolLines = (path: string, start: number) =>
    streamLines(createReadStream(path, { start }) as AsyncIterable<Buffer>);

/**
 * Reads pages in capture order from a position, following the spool as capture appends to it and
 * moving to the sealed file when capture seals an hour first. `advance` passes the page `peek`
 * returned, so a page that fails to process is read again.
 */
export class RawPageReader {
    position: RawPosition;
    readonly dir: string;
    private lines?: AsyncGenerator<{ header: RawLineHeader; pageJson: string; bytes: number }>;
    /** `bytes` is the size of the page's archived line. */
    /** `pageJson` is `page` as archived, so it can be handed on without serialising `page`. */
    private current?: RawRecord & { end: RawPosition; bytes: number; pageJson: string };

    constructor(dir: string, position: RawPosition) {
        this.dir = dir;
        this.position = position;
    }

    private async *openHour({ hour, offset }: RawPosition) {
        if (!hour) return;
        const spool = join(this.dir, SPOOL, `${hour}.ndjson`);
        if (await stat(spool).catch(() => undefined)) {
            for await (const line of spoolLines(spool, offset)) {
                const parsed = parseRawLine(spool, line, `at byte ${offset}`);
                yield { ...parsed, bytes: Buffer.byteLength(line) + 1 };
            }
            return;
        }
        const sealed = sealedPath(this.dir, hour);
        if (!(await stat(`${sealed}.json`).catch(() => undefined))) return;
        const manifest = await readManifest(sealed);
        const missing = await missingUploadedHour(sealed, manifest);
        if (missing) throw missing;
        let read = 0;
        for await (const { line, header, pageJson } of readRawFile(sealed, manifest)) {
            const bytes = Buffer.byteLength(line) + 1;
            read += bytes;
            if (read > offset) yield { header, pageJson, bytes };
        }
    }

    /** The next page, or null until capture archives another. */
    async peek() {
        if (this.current) return this.current;
        let later: string | undefined;
        for (;;) {
            this.lines ??= this.openHour(this.position);
            const next = await this.lines.next().catch((error: NodeJS.ErrnoException) => {
                // Capture sealed this hour between the check and the read; its file is there now.
                if (error.code === "ENOENT") return undefined;
                throw error;
            });
            if (next && !next.done) {
                const { hour, offset } = this.position;
                this.current = {
                    capturedAt: next.value.header.capturedAt,
                    cursor: next.value.header.cursor,
                    page: JSON.parse(next.value.pageJson) as PublicStashPage,
                    pageJson: next.value.pageJson,
                    bytes: next.value.bytes,
                    end: {
                        hour,
                        offset: offset + next.value.bytes,
                        capturedAt: next.value.header.capturedAt,
                    },
                };
                return this.current;
            }
            this.lines = undefined;
            if (!next) continue;
            if (later) {
                this.position = { ...this.position, hour: later, offset: 0 };
                later = undefined;
                continue;
            }
            // Capture finishes an hour before it starts the next, so read this hour once more
            // after seeing a later one: pages may have arrived since the last read.
            later = (await rawHours(this.dir)).find((hour) => hour > this.position.hour);
            if (!later) return null;
        }
    }

    advance() {
        if (this.current) this.position = this.current.end;
        this.current = undefined;
    }

    /** Stops reading the open hour. */
    async close() {
        await this.lines?.return(undefined);
        this.lines = undefined;
        this.current = undefined;
    }

    /** Reads again from `position`, which an earlier `position` gave: a batch that failed. */
    async rewind(position: RawPosition) {
        await this.close();
        this.position = position;
    }
}

const RAW_PAGE = "raw:";

/** How `ps_capture_page` refers to a page the raw archive keeps in place of the database. */
export function rawPageLocator({ hour, offset }: Pick<RawPosition, "hour" | "offset">) {
    return `${RAW_PAGE}${hour}:${offset}`;
}

export const isRawPageLocator = (value: string) => value.startsWith(RAW_PAGE);

let replay: RawPageReader | undefined;

/**
 * The page at `locator`. A replay reads an hour's pages in order, so the reader stays open and the
 * next page's call resumes where this one ended instead of decompressing the hour again.
 */
export async function readRawPageAt(dir: string, locator: string) {
    const [hour = "", offset = ""] = locator.slice(RAW_PAGE.length).split(":");
    if (
        replay?.dir !== dir ||
        replay.position.hour !== hour ||
        replay.position.offset !== Number(offset)
    ) {
        await replay?.close();
        replay = new RawPageReader(dir, { hour, offset: Number(offset), capturedAt: 0 });
    }
    const record = await replay.peek();
    if (!record || record.end.hour !== hour) {
        await replay.close();
        replay = undefined;
        throw new RawArchiveError(`The raw archive has no page at ${locator}.`);
    }
    replay.advance();
    return record;
}

// The upload URL's 401, 408, 429 and 5xx responses ask for a new upload URL and a retry.
const retryable = (status: number) =>
    status === 401 || status === 408 || status === 429 || status >= 500;

class B2Uploader {
    private auth?: { apiUrl: string; token: string; bucketId: string };
    private target?: { uploadUrl: string; authorizationToken: string };
    private readonly opts: B2Options;
    private readonly fetchFn: typeof fetch;
    private readonly retryDelayMs: number;

    // Plain fields: Node's type stripping, which runs the worker, rejects parameter properties.
    constructor(opts: B2Options, fetchFn: typeof fetch, retryDelayMs: number) {
        this.opts = opts;
        this.fetchFn = fetchFn;
        this.retryDelayMs = retryDelayMs;
    }

    private async authorize() {
        const basic = Buffer.from(`${this.opts.keyId}:${this.opts.applicationKey}`).toString(
            "base64",
        );
        const res = await this.fetchFn(
            "https://api.backblazeb2.com/b2api/v4/b2_authorize_account",
            {
                headers: { authorization: `Basic ${basic}` },
            },
        );
        if (!res.ok) throw new RawArchiveError(`B2 authorization failed: HTTP ${res.status}`);
        const body = (await res.json()) as {
            accountId: string;
            authorizationToken: string;
            apiInfo: { storageApi: { apiUrl: string } };
        };
        const apiUrl = body.apiInfo.storageApi.apiUrl;
        // A key limited to one bucket may list that bucket only when it is named.
        const buckets = await this.fetchFn(`${apiUrl}/b2api/v4/b2_list_buckets`, {
            method: "POST",
            headers: { authorization: body.authorizationToken, "content-type": "application/json" },
            body: JSON.stringify({ accountId: body.accountId, bucketName: this.opts.bucketName }),
        });
        if (!buckets.ok)
            throw new RawArchiveError(`B2 bucket lookup failed: HTTP ${buckets.status}`);
        const { buckets: found } = (await buckets.json()) as {
            buckets: { bucketId: string; bucketName: string }[];
        };
        const bucket = found.find((b) => b.bucketName === this.opts.bucketName);
        if (!bucket)
            throw new RawArchiveError(
                `B2 bucket ${this.opts.bucketName} is not visible to this key.`,
            );
        return { apiUrl, token: body.authorizationToken, bucketId: bucket.bucketId };
    }

    private async uploadTarget() {
        for (let attempt = 0; attempt < 2; attempt++) {
            this.auth ??= await this.authorize();
            const res = await this.fetchFn(
                `${this.auth.apiUrl}/b2api/v4/b2_get_upload_url?bucketId=${encodeURIComponent(this.auth.bucketId)}`,
                { headers: { authorization: this.auth.token } },
            );
            if (res.ok)
                return (await res.json()) as { uploadUrl: string; authorizationToken: string };
            if (res.status !== 401)
                throw new RawArchiveError(`B2 upload URL failed: HTTP ${res.status}`);
            this.auth = undefined;
        }
        throw new RawArchiveError("B2 rejected a fresh authorization token.");
    }

    async upload(
        fileName: string,
        body: Uint8Array<ArrayBuffer>,
        manifest: Pick<RawManifest, "sha1" | "sha256" | "pages">,
        contentType = "application/zstd",
    ) {
        for (let attempt = 1; ; attempt++) {
            try {
                this.target ??= await this.uploadTarget();
                const res = await this.fetchFn(this.target.uploadUrl, {
                    method: "POST",
                    headers: {
                        authorization: this.target.authorizationToken,
                        "x-bz-file-name": fileName.split("/").map(encodeURIComponent).join("/"),
                        "content-type": contentType,
                        "x-bz-content-sha1": manifest.sha1,
                        "x-bz-info-sha256": manifest.sha256,
                        "x-bz-info-pages": String(manifest.pages),
                    },
                    body,
                });
                if (res.ok) {
                    const stored = (await res.json()) as { fileId: string; contentSha1: string };
                    if (stored.contentSha1 !== manifest.sha1)
                        throw new RawArchiveError(`B2 stored ${fileName} with a different SHA-1.`);
                    return stored.fileId;
                }
                if (!retryable(res.status) || attempt >= 4)
                    throw new RawArchiveError(
                        `B2 upload of ${fileName} failed: HTTP ${res.status}`,
                    );
            } catch (error) {
                // fetch throws TypeError for network failures, which are worth another attempt.
                if (error instanceof RawArchiveError || attempt >= 4) throw error;
            }
            this.target = undefined;
            await sleep(this.retryDelayMs * 2 ** (attempt - 1));
        }
    }
}

async function uploadCompactHour(
    dir: string,
    file: string,
    manifest: RawManifest,
    b2: B2Options,
    uploader: B2Uploader,
    threads: number,
    stateDir: string,
) {
    const day = manifest.hour.slice(0, 10).replaceAll("-", "/");
    const publicDir = join(dir, "v1", day);
    const name = snapshotName(manifest.hour);
    const snapshot = join(publicDir, name);
    // Keep SQLite lookups, JSON scanning and verification off the live capture event loop.
    if (
        !(await stat(snapshot).catch((error: NodeJS.ErrnoException) => {
            if (error.code !== "ENOENT") throw error;
            return undefined;
        }))
    ) {
        await execFileAsync(process.execPath, [
            "--conditions=source",
            fileURLToPath(new URL("./raw-compact.ts", import.meta.url)),
            file,
            publicDir,
            stateDir,
            manifest.hour,
            String(threads),
        ]);
    }
    const description = new Uint8Array(await readFile(snapshot));
    const compact = parseManifest(Buffer.from(description).toString("utf8"));
    const frame = compact.frames.at(-1)!;
    if (
        frame.hour !== manifest.hour ||
        frame.pages !== manifest.pages ||
        frame.rawBytes !== manifest.rawBytes ||
        (manifest.rawSha256 && frame.rawSha256 !== manifest.rawSha256)
    )
        throw new RawArchiveError("Compact snapshot disagrees with its source hour");
    const object = frameName(frame);
    const base = `${b2.prefix}v1/${day}/`;
    if (
        manifest.pendingFrame?.bucket !== b2.bucketName ||
        manifest.pendingFrame.fileName !== base + object
    ) {
        const body = new Uint8Array(await readFile(join(publicDir, object)));
        if (digest("sha256", body) !== frame.sha256 || body.length !== frame.bytes)
            throw new RawArchiveError("Compact frame checksum mismatch");
        const fileId = await uploader.upload(base + object, body, {
            sha1: digest("sha1", body),
            sha256: frame.sha256,
            pages: frame.pages,
        });
        await writeManifest(`${file}.json`, {
            ...manifest,
            pendingFrame: { bucket: b2.bucketName, fileName: base + object, fileId },
        });
    }
    const fileId = await uploader.upload(
        base + name,
        description,
        {
            sha1: digest("sha1", description),
            sha256: digest("sha256", description),
            pages: frame.pages,
        },
        "application/json",
    );
    const { pendingFrame: _, ...original } = manifest;
    await writeManifest(`${file}.json`, {
        ...original,
        b2: {
            fileName: base + name,
            fileId,
            bucket: b2.bucketName,
            uploadedAt: Date.now(),
            format: "stash-v1",
        },
    });
}

/** Uploads sealed hours that have no B2 copy yet, oldest first, and records each in its manifest. */
export async function uploadRawHours(
    dir: string,
    b2: B2Options,
    opts: {
        fetch?: typeof fetch;
        retryDelayMs?: number;
        format?: "stash-v1";
        threads?: number;
        stateDir?: string;
    } = {},
) {
    const uploader = new B2Uploader(b2, opts.fetch ?? fetch, opts.retryDelayMs ?? 1000);
    let uploaded = 0;
    for (const file of await sealedHours(dir)) {
        const manifest = await readManifest(file);
        if (manifest.b2) continue;
        if (opts.format === "stash-v1" || manifest.pendingFrame) {
            await uploadCompactHour(
                dir,
                file,
                manifest,
                b2,
                uploader,
                opts.threads ?? 1,
                opts.stateDir ?? join(dir, ".stash-v1-writer"),
            );
            uploaded++;
            continue;
        }
        // A copy backed by a plain ArrayBuffer, which every fetch body type accepts.
        const body = new Uint8Array(await readFile(file));
        if (digest("sha256", body) !== manifest.sha256)
            throw new RawArchiveError(
                `${file} does not match its manifest checksum; not uploaded.`,
            );
        const fileName = `${b2.prefix}${relative(dir, file).replaceAll("\\", "/")}`;
        const fileId = await uploader.upload(fileName, body, manifest);
        await writeManifest(`${file}.json`, {
            ...manifest,
            b2: { fileName, fileId, bucket: b2.bucketName, uploadedAt: Date.now() },
        });
        uploaded++;
    }
    return uploaded;
}

/** Seals finished hours and returns them; see `sealRawHours`. */
export async function sealRawArchive(
    opts: RawArchiveOptions,
    now = Date.now(),
    options: { keepLatest?: boolean } = {},
) {
    return (await sealRawHours(opts.dir, now, opts.sealThreads, options)).map((m) => m.hour);
}

/**
 * Uploads every sealed hour without a B2 copy and returns how many; none without B2 settings.
 * Safe beside `sealRawArchive`: an hour is listed only once its seal has written the manifest.
 */
export async function uploadRawArchive(opts: RawArchiveOptions) {
    if (!opts.b2) return 0;
    return uploadRawHours(opts.dir, opts.b2, {
        format: opts.b2Format,
        threads: opts.sealThreads,
        stateDir: opts.dedupWorkDir,
    });
}

/** Seals finished hours, then uploads any sealed hour without a B2 copy. */
export async function maintainRawArchive(
    opts: RawArchiveOptions,
    now = Date.now(),
    options: { keepLatest?: boolean } = {},
) {
    const sealed = await sealRawArchive(opts, now, options);
    return { sealed, uploaded: await uploadRawArchive(opts) };
}
