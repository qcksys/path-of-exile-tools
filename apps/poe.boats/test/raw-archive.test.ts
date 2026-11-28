// biome-ignore-all lint/style/useNamingConvention: Fixtures preserve upstream field names.
import { execFileSync } from "node:child_process";
import { appendFile, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { createClient } from "../../../packages/poe-api-client/src/client";
import type { CurrencyExchangeSnapshot } from "../../../packages/poe-api-client/src/types";
import { readArchive } from "../../../packages/poe-stash-archive/src/index.ts";
import { ingestCx } from "../../../packages/poe-stash-ingest/src/cx/ingest";
import { ingestPs } from "../../../packages/poe-stash-ingest/src/ps/ingest";
import {
    appendExchangeDigest,
    appendRawPage,
    exchangeArchiveOptions,
    RAW_POSITION_STREAM,
    RawArchiveError,
    type RawManifest,
    RawPageReader,
    rawArchiveSettings,
    replayRawArchive,
    sealRawHours,
    uploadRawHours,
} from "../../../packages/poe-stash-ingest/src/ps/raw-archive";
import { pruneReplayedStash } from "../../../packages/poe-stash-ingest/src/ps/raw-retention";
import { setCursor } from "../../../packages/poe-stash-ingest/src/shared/cursor";
import { openDb } from "../../../packages/poe-stash-ingest/src/shared/db";

vi.mock("../../../packages/poe-stash-ingest/src/shared/auth", () => ({ REALM: undefined }));

const hour = (h: number, minute = 0) => Date.UTC(2026, 9, 28, h, minute);
type Page = Parameters<typeof appendRawPage>[1]["page"];
// Partial items keep the fixture short; the archive stores pages without reading their fields.
const page = (next: string, note = "~b/o 1 chaos") =>
    ({
        next_change_id: next,
        stashes: [
            {
                id: "stash",
                public: true,
                accountName: "seller",
                league: "Standard",
                stashType: "PremiumStash",
                items: [
                    {
                        id: "item",
                        typeLine: "Plate Vest",
                        baseType: "Plate Vest",
                        note,
                        futureField: [1, null],
                    },
                ],
            },
        ],
    }) as unknown as Page;

let dir: string;
beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "raw-archive-"));
});
afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
});

async function collect(range?: { from?: string; to?: string }) {
    const records = [];
    for await (const record of replayRawArchive(dir, range)) records.push(record);
    return records;
}

const manifest = async (hourPath: string) =>
    JSON.parse(await readFile(join(dir, `${hourPath}.ndjson.zst.json`), "utf8")) as RawManifest;

it("seals each finished hour and replays every page with its capture time and cursor", async () => {
    await appendRawPage(dir, { capturedAt: hour(10, 1), page: page("a") });
    await appendRawPage(dir, { capturedAt: hour(10, 59), cursor: "a", page: page("b") });
    await appendRawPage(dir, { capturedAt: hour(11, 30), cursor: "b", page: page("c") });
    await appendRawPage(dir, { capturedAt: hour(12, 5), cursor: "c", page: page("d") });

    const sealed = await sealRawHours(dir, hour(12, 30));
    expect(sealed.map((m) => m.hour)).toEqual(["2026-10-28T10", "2026-10-28T11"]);
    expect(await readdir(join(dir, "spool"))).toEqual(["2026-10-28T12.ndjson"]);
    expect(await manifest("2026/10/28/10")).toMatchObject({
        pages: 2,
        firstCapturedAt: hour(10, 1),
        lastCapturedAt: hour(10, 59),
        firstCursor: null,
        lastCursor: "a",
    });

    expect(await collect()).toEqual([
        { capturedAt: hour(10, 1), cursor: null, page: page("a") },
        { capturedAt: hour(10, 59), cursor: "a", page: page("b") },
        { capturedAt: hour(11, 30), cursor: "b", page: page("c") },
    ]);
    expect((await collect({ from: "2026-10-28T11" })).map((r) => r.cursor)).toEqual(["b"]);
});

it("drops a line a crash left unfinished instead of joining it to the next page", async () => {
    await appendRawPage(dir, { capturedAt: hour(10, 1), page: page("a") });
    await appendFile(join(dir, "spool", "2026-10-28T10.ndjson"), '{"capturedAt":1,"cur');
    await appendRawPage(dir, { capturedAt: hour(10, 2), cursor: "a", page: page("b") });

    await sealRawHours(dir, hour(11));
    expect((await collect()).map((r) => r.page.next_change_id)).toEqual(["a", "b"]);
});

it("rejects a damaged file before replaying any of its pages", async () => {
    for (let n = 0; n < 20; n++)
        await appendRawPage(dir, { capturedAt: hour(10, n), page: page(`p${n}`, `note ${n}`) });
    await sealRawHours(dir, hour(11));
    const file = join(dir, "2026/10/28/10.ndjson.zst");
    const bytes = await readFile(file);
    bytes[Math.floor(bytes.length / 2)]! ^= 1;
    await writeFile(file, bytes);

    const seen: unknown[] = [];
    await expect(
        (async () => {
            for await (const record of replayRawArchive(dir)) seen.push(record);
        })(),
    ).rejects.toThrow(RawArchiveError);
    expect(seen).toEqual([]);
});

it("reads the seal thread count from PS_RAW_SEAL_THREADS", () => {
    // The app types process.env with every variable it requires.
    const env = (values: Record<string, string>) => values as unknown as NodeJS.ProcessEnv;
    expect(
        rawArchiveSettings(env({ PS_RAW_ARCHIVE_DIR: "/raw", PS_RAW_SEAL_THREADS: "8" })),
    ).toEqual({ dir: "/raw", sealThreads: 8 });
    expect(rawArchiveSettings(env({ PS_RAW_ARCHIVE_DIR: "/raw" }))).toEqual({ dir: "/raw" });
    for (const value of ["0", "2.5", "eight"])
        expect(() =>
            rawArchiveSettings(env({ PS_RAW_ARCHIVE_DIR: "/raw", PS_RAW_SEAL_THREADS: value })),
        ).toThrow("PS_RAW_SEAL_THREADS");
});

const hasZstdCommand = (() => {
    try {
        execFileSync("zstd", ["--version"], { stdio: "ignore" });
        return true;
    } catch {
        return false;
    }
})();

it.skipIf(!hasZstdCommand)(
    "seals with the zstd command's threads into an hour that replays like any other",
    async () => {
        for (let n = 0; n < 20; n++)
            await appendRawPage(dir, { capturedAt: hour(10, n), page: page(`p${n}`, `note ${n}`) });
        const [sealed] = await sealRawHours(dir, hour(11), 2);
        expect(sealed).toMatchObject({ hour: "2026-10-28T10", pages: 20 });
        expect(await readdir(join(dir, "spool"))).toEqual([]);
        expect((await collect()).map((r) => r.page.next_change_id)).toEqual(
            Array.from({ length: 20 }, (_, n) => `p${n}`),
        );
    },
);

it("refuses to seal over an hour that is already sealed", async () => {
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await sealRawHours(dir, hour(11));
    await appendRawPage(dir, { capturedAt: hour(10, 5), page: page("late") });
    await expect(sealRawHours(dir, hour(11))).rejects.toThrow("already sealed");
    expect(await readdir(join(dir, "spool"))).toEqual(["2026-10-28T10.ndjson"]);
});

const b2 = {
    keyId: "key",
    applicationKey: "secret",
    bucketName: "poe-ingest-dev",
    prefix: "psapi/pc/",
};

/** Answers B2's authorize, bucket lookup and upload URL calls; `upload` answers each upload. */
function fakeB2(
    upload: (headers: Headers, body: Uint8Array<ArrayBuffer>) => Response,
    buckets = [b2.bucketName],
) {
    return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
        const target = String(url);
        const headers = new Headers(init?.headers);
        if (target === "https://api.backblazeb2.com/b2api/v4/b2_authorize_account") {
            expect(headers.get("authorization")).toBe(
                `Basic ${Buffer.from("key:secret").toString("base64")}`,
            );
            return Response.json({
                accountId: "account",
                authorizationToken: "account-token",
                apiInfo: { storageApi: { apiUrl: "https://api.example" } },
            });
        }
        if (target === "https://api.example/b2api/v4/b2_list_buckets") {
            expect(headers.get("authorization")).toBe("account-token");
            expect(JSON.parse(String(init?.body))).toEqual({
                accountId: "account",
                bucketName: b2.bucketName,
            });
            return Response.json({
                buckets: buckets.map((name) => ({ bucketId: `${name}-id`, bucketName: name })),
            });
        }
        if (target === "https://api.example/b2api/v4/b2_get_upload_url?bucketId=poe-ingest-dev-id")
            return Response.json({
                uploadUrl: "https://pod.example/upload",
                authorizationToken: "upload-token",
            });
        expect(target).toBe("https://pod.example/upload");
        return upload(headers, init?.body as Uint8Array<ArrayBuffer>);
    }) as unknown as typeof fetch;
}

it("uploads each sealed hour once, with B2 checking its SHA-1, after retrying a busy pod", async () => {
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await sealRawHours(dir, hour(11));
    const sealed = await manifest("2026/10/28/10");
    const uploads: Headers[] = [];
    const fetchFn = fakeB2((headers) => {
        uploads.push(headers);
        if (uploads.length === 1) return new Response("busy", { status: 503 });
        return Response.json({ fileId: "file-1", contentSha1: headers.get("x-bz-content-sha1") });
    });

    expect(await uploadRawHours(dir, b2, { fetch: fetchFn, retryDelayMs: 0 })).toBe(1);
    expect(uploads).toHaveLength(2);
    expect(uploads[1]!.get("x-bz-file-name")).toBe("psapi/pc/2026/10/28/10.ndjson.zst");
    expect(uploads[1]!.get("x-bz-content-sha1")).toBe(sealed.sha1);
    expect(uploads[1]!.get("x-bz-info-sha256")).toBe(sealed.sha256);
    expect((await manifest("2026/10/28/10")).b2).toMatchObject({
        fileName: "psapi/pc/2026/10/28/10.ndjson.zst",
        fileId: "file-1",
    });

    const calls = vi.mocked(fetchFn).mock.calls.length;
    expect(await uploadRawHours(dir, b2, { fetch: fetchFn, retryDelayMs: 0 })).toBe(0);
    expect(vi.mocked(fetchFn).mock.calls.length).toBe(calls);
});

it("prunes only confirmed stash files behind the committed replay position and protects raw-page references", async () => {
    const db = await openDb(":memory:");
    try {
        for (const h of [8, 9, 10, 11, 12, 13])
            await appendRawPage(dir, { capturedAt: hour(h), page: page(String(h)) });
        await sealRawHours(dir, hour(13));
        const fetch = fakeB2((headers) =>
            Response.json({ fileId: "saved", contentSha1: headers.get("x-bz-content-sha1") }),
        );
        await uploadRawHours(dir, b2, { fetch });
        const receipt = join(dir, "2026/10/28/10.ndjson.zst.json");
        const pending = await manifest("2026/10/28/10");
        delete pending.b2;
        pending.pendingFrame = { bucket: b2.bucketName, fileName: "frame", fileId: "pending" };
        await writeFile(receipt, JSON.stringify(pending));
        const prune = () => pruneReplayedStash(db.conn, dir, b2);
        expect(await prune()).toEqual({ files: 0, bytes: 0 });
        const cursor = { hour: "2026-10-28T11", offset: 12, capturedAt: hour(11) };
        await db.conn.run("BEGIN TRANSACTION");
        await setCursor(db.conn, RAW_POSITION_STREAM, JSON.stringify(cursor));
        await db.conn.run("ROLLBACK");
        expect(await prune()).toEqual({ files: 0, bytes: 0 });
        await setCursor(db.conn, RAW_POSITION_STREAM, JSON.stringify(cursor));
        await db.conn.run(
            "INSERT INTO ps_capture_page (id,realm,league,next_cursor,captured_at,response_hash) VALUES ('p','pc','all','next',$1,'raw:2026-10-28T09:0')",
            [hour(9)],
        );
        expect(await pruneReplayedStash(db.conn, dir, { ...b2, prefix: "another/" })).toEqual({
            files: 0,
            bytes: 0,
        });
        expect(await pruneReplayedStash(db.conn, dir, { ...b2, bucketName: "another" })).toEqual({
            files: 0,
            bytes: 0,
        });
        const saved = await manifest("2026/10/28/08");
        delete saved.b2!.bucket; // Older upload receipts predate the bucket field.
        await writeFile(join(dir, "2026/10/28/08.ndjson.zst.json"), JSON.stringify(saved));
        expect(await prune()).toEqual({ files: 1, bytes: saved.bytes });
        expect(await manifest("2026/10/28/08")).toEqual(saved);
        expect(await prune()).toEqual({ files: 0, bytes: 0 });
        expect((await collect()).map((r) => r.page.next_change_id)).toEqual([
            "9",
            "10",
            "11",
            "12",
        ]);
        expect(await readdir(join(dir, "spool"))).toEqual(["2026-10-28T13.ndjson"]);
        const reader = new RawPageReader(dir, { hour: "2026-10-28T08", offset: 0, capturedAt: 0 });
        await expect(reader.peek()).rejects.toThrow("Restore the archived hour");
        await reader.close();
        await db.conn.run("DELETE FROM ps_capture_page");
        expect((await prune()).files).toBe(1);
    } finally {
        await db.close();
    }
});

it("retires a compact day only after every frame is confirmed, replayed, and the writer has moved on", async () => {
    const db = await openDb(":memory:");
    try {
        const fetch = fakeB2((headers) =>
            Response.json({ fileId: "saved", contentSha1: headers.get("x-bz-content-sha1") }),
        );
        const options = { fetch, format: "stash-v1" as const };
        for (const h of [8, 9])
            await appendRawPage(dir, { capturedAt: hour(h), page: page(String(h)) });
        await sealRawHours(dir, hour(10));
        await uploadRawHours(dir, b2, options);
        const prune = () => pruneReplayedStash(db.conn, dir, b2);
        const commit = (h: number) =>
            setCursor(
                db.conn,
                RAW_POSITION_STREAM,
                JSON.stringify({
                    hour: new Date(hour(h)).toISOString().slice(0, 13),
                    offset: 10,
                    capturedAt: hour(h),
                }),
            );
        await commit(9);
        expect((await prune()).files).toBe(1);
        const day = join(dir, "v1/2026/10/28");
        expect(await readdir(day)).toHaveLength(4);
        await commit(24);
        expect((await prune()).files).toBe(1);
        expect(await readdir(day)).toHaveLength(4);
        await appendRawPage(dir, { capturedAt: hour(24), page: page("next") });
        await sealRawHours(dir, hour(25));
        await uploadRawHours(dir, b2, options);
        const receipt = join(dir, "2026/10/28/08.ndjson.zst.json");
        const ack = await manifest("2026/10/28/08");
        await writeFile(receipt, JSON.stringify({ ...ack, b2: undefined }));
        expect((await prune()).files).toBe(0);
        await writeFile(receipt, JSON.stringify(ack));
        const firstFrame = join(day, (await readdir(day)).find((name) => name.startsWith("08-"))!);
        const bytes = await readFile(firstFrame);
        await appendFile(firstFrame, "damaged");
        await expect(prune()).rejects.toThrow("length differs");
        expect(await readdir(day)).toContain("09.stash-v1.json.retiring");
        await writeFile(firstFrame, bytes);
        expect((await prune()).files).toBe(3);
        expect(await readdir(day)).toEqual([]);
        expect(await readdir(join(dir, "v1/2026/10/29"))).toHaveLength(2);
        expect(await prune()).toEqual({ files: 0, bytes: 0 });
    } finally {
        await db.close();
    }
}, 60_000);

it("fails an upload B2 stored with a different SHA-1", async () => {
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await sealRawHours(dir, hour(11));
    const fetchFn = fakeB2(() => Response.json({ fileId: "file-1", contentSha1: "0".repeat(40) }));
    await expect(uploadRawHours(dir, b2, { fetch: fetchFn, retryDelayMs: 0 })).rejects.toThrow(
        "different SHA-1",
    );
    expect((await manifest("2026/10/28/10")).b2).toBeUndefined();
});

it("publishes a replayable compact archive hourly and resumes a failed snapshot upload", async () => {
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await appendRawPage(dir, { capturedAt: hour(11), cursor: "a", page: page("b") });
    await sealRawHours(dir, hour(12));
    const names: string[] = [];
    const objects = new Map<string, Uint8Array<ArrayBuffer>>();
    let fail = true;
    const fetchFn = fakeB2((headers, body) => {
        const name = headers.get("x-bz-file-name")!;
        names.push(name);
        if (fail && name.endsWith("10.stash-v1.json")) {
            fail = false;
            return new Response(null, { status: 403 });
        }
        objects.set(name, body);
        return Response.json({ fileId: name, contentSha1: headers.get("x-bz-content-sha1") });
    });
    const options = { format: "stash-v1" as const, fetch: fetchFn, retryDelayMs: 0 };
    await expect(uploadRawHours(dir, b2, options)).rejects.toThrow("403");
    expect((await manifest("2026/10/28/10")).b2).toBeUndefined();
    expect(await uploadRawHours(dir, b2, options)).toBe(2);
    expect(names.filter((n) => n.endsWith(".zst"))).toHaveLength(2);
    expect(names.at(-1)).toBe("psapi/pc/v1/2026/10/28/11.stash-v1.json");
    const snapshot = new URL(names.at(-1)!, "https://downloads.example/");
    const download: typeof fetch = async (url) => {
        const bytes = objects.get(new URL(String(url)).pathname.slice(1));
        return bytes ? new Response(bytes) : new Response(null, { status: 404 });
    };
    expect(await Array.fromAsync(readArchive(snapshot, { fetch: download }))).toEqual(
        await collect(),
    );
    expect((await manifest("2026/10/28/11")).b2?.format).toBe("stash-v1");
    expect(await uploadRawHours(dir, b2, options)).toBe(0);
}, 60_000);

it("names the bucket when the key cannot see it", async () => {
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await sealRawHours(dir, hour(11));
    const fetchFn = fakeB2(() => Response.json({}), []);
    await expect(uploadRawHours(dir, b2, { fetch: fetchFn, retryDelayMs: 0 })).rejects.toThrow(
        "B2 bucket poe-ingest-dev is not visible to this key.",
    );
});

it("keeps every fetched page, unfiltered, before live capture processes it", async () => {
    const db = await openDb(":memory:");
    const client = createClient({ userAgent: "raw-archive-test", token: "inert" });
    const fetched = {
        ...page("next"),
        stashes: [
            ...page("next").stashes,
            { ...page("next").stashes[0]!, id: "other", league: "Other" },
        ],
    };
    vi.spyOn(client.public, "stashTabs").mockResolvedValue(fetched as never);
    try {
        await ingestPs(db.conn, client, {
            pages: 1,
            league: "Standard",
            cursor: "start",
            rawArchiveDir: dir,
        });
    } finally {
        await db.close();
    }
    const spool = await readdir(join(dir, "spool"));
    expect(spool).toHaveLength(1);
    const [line] = (await readFile(join(dir, "spool", spool[0]!), "utf8")).trim().split("\n");
    const record = JSON.parse(line!);
    expect(record).toMatchObject({ cursor: "start", page: fetched });
    expect(record.capturedAt).toBeGreaterThan(Date.now() - 60_000);
});

const exchangeHour = Date.UTC(2026, 9, 28, 9) / 1000;
const digest = (league: string): CurrencyExchangeSnapshot => ({
    next_change_id: exchangeHour + 3600,
    markets: [
        {
            league,
            market_id: "chaos|divine",
            lowest_ratio: { chaos: 100, divine: 1 },
            highest_ratio: { chaos: 110, divine: 1 },
            volume_traded: { chaos: 1000, divine: 10 },
            lowest_stock: { chaos: 100, divine: 1 },
            highest_stock: { chaos: 1000, divine: 10 },
        },
    ],
});

it("keeps every fetched exchange digest, unfiltered, before writing it to the database", async () => {
    const db = await openDb(":memory:");
    const client = createClient({ userAgent: "raw-archive-test", token: "inert" });
    const fetched = {
        ...digest("Standard"),
        markets: [...digest("Standard").markets, ...digest("Other").markets],
    };
    vi.spyOn(client.public, "currencyExchange").mockResolvedValue(fetched);
    const exchange = exchangeArchiveOptions({ dir });
    try {
        await ingestCx(db.conn, client, {
            fromHour: exchangeHour,
            catchUp: false,
            league: "Standard",
            archiveDir: exchange.dir,
        });
    } finally {
        await db.close();
    }
    await sealRawHours(exchange.dir, Date.now() + 2 * 3_600_000);
    const records = [];
    for await (const record of replayRawArchive(exchange.dir)) records.push(record);
    expect(records).toEqual([
        { capturedAt: expect.any(Number), cursor: String(exchangeHour), page: fetched },
    ]);
});

it("seals and uploads exchange digests below the raw archive, apart from its stash pages", async () => {
    const exchange = exchangeArchiveOptions({ dir, b2 });
    expect(exchange).toEqual({
        dir: join(dir, "cxapi"),
        b2: { ...b2, prefix: "psapi/pc/cxapi/" },
    });
    await appendRawPage(dir, { capturedAt: hour(10), page: page("a") });
    await appendExchangeDigest(exchange.dir, {
        capturedAt: hour(10, 5),
        hour: exchangeHour,
        digest: digest("Standard"),
    });
    expect((await sealRawHours(exchange.dir, hour(11))).map((m) => m.hour)).toEqual([
        "2026-10-28T10",
    ]);
    await sealRawHours(dir, hour(11));

    expect((await collect()).map((r) => r.page)).toEqual([page("a")]);
    const names: string[] = [];
    const fetchFn = fakeB2((headers) => {
        names.push(headers.get("x-bz-file-name")!);
        return Response.json({ fileId: "file", contentSha1: headers.get("x-bz-content-sha1") });
    });
    await uploadRawHours(dir, b2, { fetch: fetchFn, retryDelayMs: 0 });
    await uploadRawHours(exchange.dir, exchange.b2!, { fetch: fetchFn, retryDelayMs: 0 });
    expect(names).toEqual([
        "psapi/pc/2026/10/28/10.ndjson.zst",
        "psapi/pc/cxapi/2026/10/28/10.ndjson.zst",
    ]);
});
