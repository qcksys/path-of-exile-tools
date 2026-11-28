import { readdir, readFile, rename, stat, unlink } from "node:fs/promises";
import { join, relative } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { frameName, parseManifest, snapshotName } from "@qcksys/poe-stash-archive";
import { getCursor } from "#src/shared/cursor.ts";
import { queryAll } from "#src/shared/db.ts";
import {
    type B2Options,
    RAW_POSITION_STREAM,
    type RawManifest,
    type RawPosition,
} from "./raw-archive.ts";

/** Run on the replay worker's connection between transactions. The capture process owns uploads. */
export async function pruneReplayedStash(
    conn: DuckDBConnection,
    dir: string,
    destination: Pick<B2Options, "prefix" | "bucketName">,
) {
    const result = { files: 0, bytes: 0 };
    const stored = await getCursor(conn, RAW_POSITION_STREAM);
    if (!stored) return result;
    const pos = JSON.parse(stored) as RawPosition;
    if (!pos.hour || pos.offset === 0) return result;
    if (
        !Number.isSafeInteger(pos.offset) ||
        pos.offset < 0 ||
        !Number.isSafeInteger(pos.capturedAt) ||
        new Date(pos.capturedAt).toISOString().slice(0, 13) !== pos.hour
    )
        throw new Error("Invalid committed raw replay position");
    const references = await queryAll<{ hour: string }>(
        conn,
        "SELECT DISTINCT substr(response_hash, 5, 13) AS hour FROM ps_capture_page WHERE starts_with(response_hash, 'raw:')",
    );
    const pinned = new Set(references.map((row) => row.hour));
    const eligible = (hour: string) => hour < pos.hour && !pinned.has(hour);
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    const files = new Set(
        entries
            .filter((entry) => entry.isFile())
            .map((entry) =>
                relative(dir, join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
            ),
    );
    const rawName = (hour: string) =>
        `${hour.slice(0, 10).replaceAll("-", "/")}/${hour.slice(11)}.ndjson.zst`;
    const receipts = new Map<string, RawManifest>();
    async function confirmed(hour: string) {
        const raw = rawName(hour);
        const receipt = `${raw}.json`;
        if (!files.has(receipt)) return;
        let manifest = receipts.get(hour);
        if (!manifest) {
            manifest = JSON.parse(await readFile(join(dir, receipt), "utf8")) as RawManifest;
            receipts.set(hour, manifest);
        }
        const b2 = manifest.b2;
        if (
            manifest.hour !== hour ||
            !Number.isSafeInteger(manifest.bytes) ||
            manifest.bytes <= 0 ||
            manifest.pendingFrame ||
            !b2 ||
            typeof b2.fileId !== "string" ||
            !b2.fileId.trim() ||
            (b2.bucket !== undefined && b2.bucket !== destination.bucketName) ||
            !Number.isSafeInteger(b2.uploadedAt) ||
            b2.uploadedAt <= 0
        )
            return;
        const name =
            b2.format === "stash-v1" ? `v1/${raw.replace(".ndjson.zst", ".stash-v1.json")}` : raw;
        if (
            (b2.format === undefined || b2.format === "stash-v1") &&
            b2.fileName === destination.prefix + name
        )
            return manifest;
    }
    async function remove(name: string, expectedBytes?: number) {
        if (!files.has(name)) return;
        const path = join(dir, name);
        const { size } = await stat(path);
        if (expectedBytes !== undefined && size !== expectedBytes)
            throw new Error(`Local stash file length differs from its receipt: ${name}`);
        await unlink(path);
        result.bytes += size;
        result.files++;
    }
    const latestSnapshots = new Map<string, string>();
    for (const file of [...files].sort()) {
        const raw = /^(\d{4}\/\d{2}\/\d{2})\/(\d{2})\.ndjson\.zst$/.exec(file);
        if (raw) {
            const hour = `${raw[1]!.replaceAll("/", "-")}T${raw[2]}`;
            if (eligible(hour)) {
                const ack = await confirmed(hour);
                if (ack) await remove(file, ack.bytes);
            }
        }
        const snapshot = /^v1\/(\d{4}\/\d{2}\/\d{2})\/\d{2}\.stash-v1\.json(?:\.retiring)?$/.exec(
            file,
        );
        if (snapshot) latestSnapshots.set(snapshot[1]!, file);
    }
    // A confirmed snapshot on a later day proves the daily writer has rolled over.
    let laterConfirmed = false;
    for (const [day, latest] of [...latestSnapshots].reverse()) {
        const utcDay = day.replaceAll("/", "-");
        const hour = `${utcDay}T${latest.split("/").at(-1)!.slice(0, 2)}`;
        if ((await confirmed(hour))?.b2?.format !== "stash-v1") continue;
        const closed = laterConfirmed;
        laterConfirmed = true;
        if (!closed || !eligible(hour)) continue;
        const snapshot = parseManifest(await readFile(join(dir, latest), "utf8"));
        if (snapshot.day !== utcDay || snapshot.frames.at(-1)?.hour !== hour)
            throw new Error(`Compact snapshot does not match its path: ${latest}`);
        let ready = true;
        for (const frame of snapshot.frames) {
            const ack = await confirmed(frame.hour);
            if (
                !eligible(frame.hour) ||
                ack?.b2?.format !== "stash-v1" ||
                ack.rawBytes !== frame.rawBytes ||
                ack.pages !== frame.pages ||
                (ack.rawSha256 && ack.rawSha256 !== frame.rawSha256)
            ) {
                ready = false;
                break;
            }
        }
        if (!ready) continue;
        const base = `v1/${day}/`;
        for (const frame of snapshot.frames.slice(0, -1))
            await remove(base + snapshotName(frame.hour));
        // Keep the list of frames until all unlinks finish, including across a process restart.
        const retiring = `${base}${snapshotName(hour)}.retiring`;
        if (latest !== retiring) {
            await rename(join(dir, latest), join(dir, retiring));
            files.add(retiring);
        }
        for (const frame of snapshot.frames) await remove(base + frameName(frame), frame.bytes);
        await remove(retiring);
    }
    return result;
}
