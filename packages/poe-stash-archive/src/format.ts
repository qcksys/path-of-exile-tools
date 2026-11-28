import { createHash } from "node:crypto";
import type { PublicStashPage } from "@poe-tools/api-client";

export type StashPage = PublicStashPage;

export interface ArchiveRecord<Page = StashPage> {
    capturedAt: number;
    cursor: string | null;
    page: Page;
}

export interface ArchiveFrame {
    hour: string;
    pages: number;
    rawBytes: number;
    rawSha256: string;
    packedBytes: number;
    bytes: number;
    sha256: string;
}

export interface ArchiveManifest {
    format: "poe-stash-v1";
    day: string;
    frames: ArchiveFrame[];
}

export const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const frameName = (frame: ArchiveFrame) => `${frame.hour.slice(-2)}-${frame.sha256}.zst`;
export const snapshotName = (hour: string) => `${hour.slice(-2)}.stash-v1.json`;
export const utcHour = (time: number) => new Date(time).toISOString().slice(0, 13);
export const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function assertHour(hour: string) {
    const time = Date.parse(`${hour}:00:00Z`);
    if (
        !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3])$/.test(hour) ||
        !Number.isFinite(time) ||
        utcHour(time) !== hour
    )
        throw new Error(`Invalid UTC hour: ${hour}`);
}

export function serializeRecord(record: ArchiveRecord<unknown>) {
    const page = JSON.stringify(record.page);
    const header = JSON.stringify({
        capturedAt: record.capturedAt,
        cursor: record.cursor,
        sha256: hash(page),
    });
    return `${header.slice(0, -1)},"page":${page}}`;
}

export function inspectLine(line: string) {
    const split = line.indexOf(',"page":');
    if (split < 0 || !line.endsWith("}") || line.includes("\n") || line.includes("\0"))
        throw new Error("Expected one complete captured NDJSON record");
    const header = JSON.parse(`${line.slice(0, split)}}`) as {
        capturedAt: number;
        cursor: string | null;
        sha256: string;
    };
    const pageJson = line.slice(split + 8, -1);
    if (
        !Number.isSafeInteger(header.capturedAt) ||
        !(header.cursor === null || typeof header.cursor === "string") ||
        hash(pageJson) !== header.sha256
    )
        throw new Error("Invalid capture header or page checksum");
    return { ...header, pageJson };
}

export function parseManifest(json: string): ArchiveManifest {
    const m = JSON.parse(json) as ArchiveManifest;
    if (
        m?.format !== "poe-stash-v1" ||
        !Array.isArray(m.frames) ||
        !m.frames.length ||
        m.frames.length > 24
    )
        throw new Error("Unsupported or invalid stash archive manifest");
    let previous = "";
    let packed = 0;
    for (const f of m.frames) {
        assertHour(f.hour);
        if (
            f.hour.slice(0, 10) !== m.day ||
            f.hour <= previous ||
            ![f.pages, f.rawBytes, f.packedBytes, f.bytes].every(
                (n) => Number.isSafeInteger(n) && n > 0,
            ) ||
            ![f.sha256, f.rawSha256].every((s) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s))
        )
            throw new Error("Invalid stash archive frame");
        packed += f.packedBytes;
        if (!Number.isSafeInteger(packed))
            throw new Error("Stash archive exceeds safe byte offsets");
        previous = f.hour;
    }
    return m;
}
