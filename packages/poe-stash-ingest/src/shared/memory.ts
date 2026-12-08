import type { DuckDBConnection } from "@duckdb/node-api";
import { queryAll } from "#src/shared/db.ts";

const GIB = 1024 ** 3;

const BINARY_UNITS: Record<string, number> = {
    bytes: 1,
    kib: 1024,
    mib: 1024 ** 2,
    gib: 1024 ** 3,
    tib: 1024 ** 4,
};

/** Bytes of a DuckDB size setting as `current_setting` shows it, such as "7.4 GiB". */
export function settingBytes(text: string) {
    const match = /^\s*([\d.]+)\s*([a-z]+)\s*$/i.exec(text);
    const unit = match && BINARY_UNITS[match[2]!.toLowerCase()];
    return match && unit ? Number(match[1]) * unit : undefined;
}

/** Whether committed updates held in memory (bytes) have passed a quarter of DuckDB's limit. */
export function holdsTooManyUpdates(held: number, memoryLimit: string) {
    const limit = settingBytes(memoryLimit);
    return limit !== undefined && held > limit / 4;
}

/** Committed updates DuckDB holds in memory until a checkpoint (bytes), and its memory limit. */
export async function heldUpdates(conn: DuckDBConnection) {
    const [memory] = await queryAll<{ held: number; limit: string }>(
        conn,
        `SELECT coalesce((SELECT sum(memory_usage_bytes) FROM duckdb_memory() WHERE tag = 'TRANSACTION'), 0)::DOUBLE AS held,
            current_setting('memory_limit') AS limit`,
    );
    return memory!;
}

/**
 * DuckDB's memory by `duckdb_memory()` tag, largest first, such as
 * "7.1 of 7.4 GiB: ART_INDEX 3.2, TRANSACTION 1.9, ALLOCATOR 1.1, spilled 0.4".
 */
export async function memoryByTag(conn: DuckDBConnection): Promise<string> {
    const tags = await queryAll<{ tag: string; used: number; spilled: number }>(
        conn,
        `SELECT tag, memory_usage_bytes::DOUBLE AS used, temporary_storage_bytes::DOUBLE AS spilled
        FROM duckdb_memory() ORDER BY memory_usage_bytes DESC`,
    );
    const [{ limit } = { limit: "" }] = await queryAll<{ limit: string }>(
        conn,
        "SELECT current_setting('memory_limit') AS limit",
    );
    const gib = (bytes: number) => (bytes / GIB).toFixed(1);
    const used = tags.reduce((sum, tag) => sum + tag.used, 0);
    const spilled = tags.reduce((sum, tag) => sum + tag.spilled, 0);
    const shown = tags
        .filter((tag) => tag.used >= 0.05 * GIB)
        .map((tag) => `${tag.tag} ${gib(tag.used)}`);
    if (spilled >= 0.05 * GIB) shown.push(`spilled ${gib(spilled)}`);
    return `${gib(used)} of ${limit}: ${shown.join(", ") || "nothing above 0.05 GiB"}`;
}
