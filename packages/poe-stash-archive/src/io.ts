import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createZstdDecompress } from "node:zlib";
import { type ArchiveFrame, frameName, parseManifest, utf8 } from "./format.ts";

export type ArchiveLocation = string | URL;
export async function* utf8Lines(input: AsyncIterable<Buffer>, requireLastNewline: boolean) {
    let parts: Buffer[] = [];
    for await (const bytes of input) {
        let start = 0;
        for (let nl = bytes.indexOf(10); nl >= 0; nl = bytes.indexOf(10, start)) {
            parts.push(bytes.subarray(start, nl));
            yield utf8.decode(Buffer.concat(parts));
            parts = [];
            start = nl + 1;
        }
        if (start < bytes.length) parts.push(bytes.subarray(start));
    }
    if (parts.length) {
        if (requireLastNewline) throw new Error("Incomplete captured NDJSON record");
        yield utf8.decode(Buffer.concat(parts));
    }
}
export interface ReadOptions {
    from?: string;
    to?: string;
    fetch?: typeof fetch;
    tempDir?: string;
}

function location(value: ArchiveLocation) {
    if (value instanceof URL) return value.protocol === "file:" ? fileURLToPath(value) : value;
    return /^https?:\/\//i.test(value) ? new URL(value) : value;
}

export function isLegacyHour(source: ArchiveLocation) {
    const path = location(source);
    return (typeof path === "string" ? path : path.pathname).endsWith(".ndjson.zst");
}

export async function openSource(source: ArchiveLocation, fetchFn?: typeof fetch) {
    const path = location(source);
    if (typeof path === "string") return createReadStream(path);
    const reader = (await response(path, fetchFn)).body!.getReader();
    return Readable.from(
        (async function* () {
            try {
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) return;
                    yield value;
                }
            } finally {
                try {
                    await reader.cancel();
                } finally {
                    reader.releaseLock();
                }
            }
        })(),
        { objectMode: false },
    );
}

async function response(url: URL, fetchFn = fetch) {
    if (url.protocol !== "https:" && url.protocol !== "http:")
        throw new Error("Unsupported archive URL");
    const res = await fetchFn(url);
    if (!res.ok || !res.body) {
        await res.body?.cancel();
        throw new Error(`Unable to read stash archive: HTTP ${res.status}`);
    }
    return res;
}

export async function loadManifest(source: ArchiveLocation, fetchFn?: typeof fetch) {
    const path = location(source);
    return parseManifest(
        typeof path === "string"
            ? await readFile(path, "utf8")
            : await (await response(path, fetchFn)).text(),
    );
}

export async function frameStream(
    source: ArchiveLocation,
    frame: ArchiveFrame,
    fetchFn?: typeof fetch,
) {
    const path = location(source);
    const name = frameName(frame);
    return openSource(
        typeof path === "string" ? join(dirname(path), name) : new URL(name, path),
        fetchFn,
    );
}

export async function expandFrame(
    input: Readable,
    frame: ArchiveFrame,
    history: string,
    offset: number,
) {
    const digest = createHash("sha256");
    let compressed = 0;
    let packed = 0;
    await pipeline(
        input,
        async function* (chunks) {
            for await (const bytes of chunks) {
                compressed += bytes.length;
                if (compressed > frame.bytes)
                    throw new Error("Compressed frame exceeds its declared size");
                digest.update(bytes);
                yield bytes;
            }
        },
        createZstdDecompress(),
        async function* (chunks) {
            for await (const bytes of chunks) {
                packed += bytes.length;
                if (packed > frame.packedBytes)
                    throw new Error("Packed frame exceeds its declared size");
                yield bytes;
            }
        },
        createWriteStream(history, { flags: offset ? "r+" : "w", start: offset }),
    );
    if (
        compressed !== frame.bytes ||
        packed !== frame.packedBytes ||
        digest.digest("hex") !== frame.sha256
    )
        throw new Error("Compressed frame checksum or length mismatch");
}
