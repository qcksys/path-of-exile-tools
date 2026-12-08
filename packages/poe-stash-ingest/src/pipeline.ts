import type { DuckDBConnection } from "@duckdb/node-api";
import type { PoeApiClient } from "@poe-tools/api-client";
import type { IngestStatus } from "@poe-tools/market";
import { ingestCx } from "#src/cx/ingest.ts";
import { rollupCx } from "#src/cx/rollup.ts";
import { flushCheckpoints } from "#src/ps/checkpoints.ts";
import type { EquipmentDiagnostics } from "#src/ps/equipment-diagnostics.ts";
import {
    hasPendingReclassification,
    reclassifyArchivedEquipment,
} from "#src/ps/equipment-reclassify.ts";
import { rollupEquipment } from "#src/ps/equipment-rollup.ts";
import { ingestPs } from "#src/ps/ingest.ts";
import {
    invalidateEquipmentState,
    invalidateListingState,
    reconcileEquipmentState,
    reconcileListingState,
} from "#src/ps/listing-state-cache.ts";
import {
    type B2Options,
    maintainRawArchive,
    type RawArchiveOptions,
    type RawPageReader,
} from "#src/ps/raw-archive.ts";
import { pruneReplayedStash } from "#src/ps/raw-retention.ts";
import { rollupPs } from "#src/ps/rollup.ts";
import { type ArchiveOptions, archiveBehindStream, archiveOldData } from "#src/shared/archive.ts";
import { REALM } from "#src/shared/auth.ts";
import { collectStandardAlongsideLeague } from "#src/shared/collector-art.ts";
import { getCursor } from "#src/shared/cursor.ts";
import { queryAll, TransactionRollbackError } from "#src/shared/db.ts";
import { deliverLeagues } from "#src/shared/leagues.ts";
import { heldUpdates, holdsTooManyUpdates, memoryByTag } from "#src/shared/memory.ts";
import { configureSource } from "#src/shared/source.ts";

const ARCHIVE_INTERVAL_MS = 3_600_000;
// A worker reading a backlog advances less than an hour of stream per cycle; two hours a cycle
// also clears the hours that build up before this archive is first enabled.
const ARCHIVE_HOURS_PER_CYCLE = 2;
const LEAGUE_INTERVAL_MS = 3_600_000;
let leaguesDeliveredAt = 0;
// Each reclassified hour re-delivers the 24 hours whose windows include it, so with fast cycles
// PS_RECLASSIFY_PAGES_PER_HOUR caps the receiver's write load; unset, every cycle reclassifies.
let reclassifyTokens = 0;
let reclassifyRefilledAt = Date.now();

function reclassifyAllowance(cycleLimit: number) {
    const perHour = Number(process.env.PS_RECLASSIFY_PAGES_PER_HOUR);
    if (!(perHour > 0)) return cycleLimit;
    const now = Date.now();
    reclassifyTokens = Math.min(
        cycleLimit,
        reclassifyTokens + ((now - reclassifyRefilledAt) * perHour) / 3_600_000,
    );
    reclassifyRefilledAt = now;
    return Math.floor(reclassifyTokens);
}

function spendReclassifyAllowance(pages: number) {
    if (Number(process.env.PS_RECLASSIFY_PAGES_PER_HOUR) > 0)
        reclassifyTokens = Math.max(0, reclassifyTokens - pages);
}
let archiveCheckedAt = 0;
let archiveBacklog = false;
// Sealing an hour at zstd level 19 takes minutes, so it runs beside capture and reports
// its failure on the next cycle.
let rawMaintenanceRunning = false;
let rawMaintenanceError: unknown;

/** A DuckDB memory failure, here or as a cause. Only `Error` messages are read. */
const outOfMemory = (error: unknown): boolean =>
    error instanceof Error && (error.message.includes("Out of Memory") || outOfMemory(error.cause));

function operationFailure(operation: string, error: unknown) {
    return error instanceof TransactionRollbackError
        ? error
        : new Error(`${operation} failed`, { cause: error });
}

/**
 * Exchange hours before this one have been captured: the cursor passed them, or, as the feed's
 * tail can name its own hour as the next, they have stored markets.
 */
async function exchangeCapturedBeforeHour(conn: DuckDBConnection) {
    const cursor = Number(await getCursor(conn, "cxapi"));
    const [stored] = await queryAll<{ hour: number | null }>(
        conn,
        "SELECT max(observed_hour)::BIGINT AS hour FROM cx_market_hour",
    );
    return Math.max(
        Number.isFinite(cursor) ? cursor : 0,
        stored?.hour === null || stored?.hour === undefined ? 0 : Number(stored.hour) + 3600,
    );
}

/** The worker's in-memory rows forget removed rows archiving moved out of their tables. */
async function reconcileArchived(conn: DuckDBConnection, rows: Record<string, number>) {
    if (rows.ps_listing) await reconcileListingState(conn);
    if (rows.ps_equipment_listing) await reconcileEquipmentState(conn);
}

export async function flushRollups(
    conn: DuckDBConnection,
    opts: {
        league?: string | null;
        dryRun?: boolean;
        limit?: number;
        /** Hold back stash hours from this one on; by default, the current hour. */
        stashBeforeHour?: number;
        /** Hold back market hours from this one on: the receiver prices them at their exchange. */
        exchangeBeforeHour?: number;
        onProgress?: (hours: number, rows: number) => Promise<void>;
        onBatch?: () => Promise<void>;
        /** Runs once, before the first equipment rollup. */
        beforeEquipment?: () => Promise<void>;
        /**
         * Minutes a delivered stash hour waits after its last delivery before its changes are sent
         * again; by default they are sent at once. An hour never delivered is never held back.
         */
        redeliverAfterMinutes?: number;
    } = {},
) {
    const pending = await queryAll<{ stream: string; league: string; hour: number }>(
        conn,
        `
        WITH observations AS (
            SELECT league, observed_hour AS hour, last_seen_at AS changed_at, icon_asset, identified, item_key FROM ps_listing_hour
            UNION ALL
            SELECT league, epoch(date_trunc('hour', removed_at))::BIGINT, updated_at, icon_asset, identified, item_key FROM ps_sale
        ), dirty AS (
            SELECT DISTINCT 'psapi' AS stream, l.league, l.hour
            FROM observations l
            LEFT JOIN rollup_state r ON r.stream_name = 'psapi' AND r.league = l.league AND r.hour = l.hour
            LEFT JOIN icon_basemap b ON b.icon_asset = l.icon_asset
            WHERE (l.identified OR NOT starts_with(l.item_key, 'unid:') OR b.name IS NOT NULL)
                AND (r.pushed_at IS NULL OR (
                    (l.changed_at > r.pushed_at OR b.first_seen_at > r.pushed_at)
                    -- The receiver recomputes the whole day of each changed item it is sent.
                    AND r.pushed_at <= current_timestamp::TIMESTAMP - to_minutes($5::BIGINT)))
            UNION ALL
            SELECT DISTINCT 'cxapi', l.league, l.observed_hour FROM cx_market_hour l
            LEFT JOIN rollup_state r ON r.stream_name = 'cxapi' AND r.league = l.league AND r.hour = l.observed_hour
            WHERE r.pushed_at IS NULL
            UNION ALL
            SELECT DISTINCT 'equipment', l.league, l.hour FROM ps_equipment_cohort_hour l
            LEFT JOIN rollup_state r ON r.stream_name = 'equipment' AND r.league = l.league AND r.hour = l.hour
            WHERE r.pushed_at IS NULL OR l.changed_at > r.pushed_at
        ) SELECT * FROM dirty
        -- The exchange is captured for every league, whatever the database's season.
        WHERE hour < epoch(date_trunc('hour', current_timestamp))
            AND (stream = 'cxapi' OR $3 IS NULL OR hour < $3)
            AND (stream <> 'psapi' OR $4 IS NULL OR hour < $4)
            AND ($1 IS NULL OR league = $1 OR stream = 'cxapi'
                OR ($6 AND stream = 'psapi' AND league = 'Standard'))
        -- The receiver prices a stash hour at that hour's exchange, so the exchange goes first.
        -- Equipment reclassification re-dirties days of hours; it must not hold back market hours.
        ORDER BY CASE stream WHEN 'cxapi' THEN 0 WHEN 'psapi' THEN 1 ELSE 2 END, hour, league
        LIMIT $2`,
        [
            opts.league ?? null,
            opts.limit ?? 168,
            opts.stashBeforeHour ?? null,
            opts.exchangeBeforeHour ?? null,
            opts.redeliverAfterMinutes ?? 0,
            collectStandardAlongsideLeague(REALM ?? "pc", opts.league),
        ],
    ).catch((error: unknown) => {
        throw operationFailure("Pending rollup discovery", error);
    });
    let rows = 0;
    let hours = 0;
    let equipmentStarted = false;
    for (const entry of pending) {
        if (entry.stream === "equipment" && !equipmentStarted) {
            equipmentStarted = true;
            await opts.beforeEquipment?.();
        }
        const rollup =
            entry.stream === "equipment"
                ? rollupEquipment
                : entry.stream === "cxapi"
                  ? rollupCx
                  : (...[db, target]: Parameters<typeof rollupPs>) =>
                        // A sale's status keeps changing for days; each must not resend its hour.
                        rollupPs(db, { ...target, changedOnly: true });
        rows += (
            await rollup(conn, {
                hour: Number(entry.hour),
                league: entry.league,
                dryRun: opts.dryRun,
                onBatch: opts.onBatch,
            }).catch((error: unknown) => {
                throw operationFailure(
                    `${entry.stream} rollup for hour ${Number(entry.hour)}`,
                    error,
                );
            })
        ).rows;
        await opts.onProgress?.(++hours, rows);
    }
    return { hours: pending.length, rows };
}

export async function runPipeline(
    conn: DuckDBConnection,
    client: PoeApiClient,
    opts: {
        pages: number;
        league?: string | null;
        cursor?: string;
        currency?: boolean;
        observedAt?: Date;
        listingsObservedAt?: Date;
        equipmentDiagnostics?: EquipmentDiagnostics;
        onStatus?: (patch: Partial<IngestStatus>) => Promise<void>;
        currencyFromHour?: number;
        currencyHours?: number;
        archive?: ArchiveOptions;
        rawArchive?: RawArchiveOptions;
        /** Keeps, seals and uploads every fetched exchange digest, like `rawArchive` pages. */
        exchangeArchive?: RawArchiveOptions;
        /** Deliver the realm's league list to poe.boats, at most hourly. */
        leagues?: boolean;
        /** Read pages a capture process archived instead of fetching them. */
        spool?: RawPageReader;
        /** B2 destination of the separate stash archive eligible for local retention. */
        rawRetention?: Pick<B2Options, "bucketName" | "prefix">;
    },
) {
    await configureSource(conn, REALM ?? "pc", opts.league ?? null);
    const errors: unknown[] = [];
    const failedStages: IngestStatus["failedStages"] = [];
    const update = opts.onStatus ?? (async () => {});
    async function failStage(
        stage: IngestStatus["failedStages"][number],
        operation: string,
        error: unknown,
    ) {
        if (!failedStages.includes(stage)) failedStages.push(stage);
        if (error instanceof TransactionRollbackError) {
            try {
                await update({
                    state: "error",
                    failedStages: [...failedStages],
                    completedAt: Date.now(),
                });
            } catch {
                console.error("Worker status could not be updated before stopping.");
            }
            throw error;
        }
        if (outOfMemory(error))
            await memoryByTag(conn).then(
                (memory) =>
                    console.error(`${operation} ran out of memory; DuckDB memory ${memory}`),
                () => {},
            );
        errors.push(operationFailure(operation, error));
    }
    await update({
        state: "running",
        stage: "stash",
        failedStages,
        progressAt: Date.now(),
        pages: 0,
        equipmentObserved: 0,
        deliveredHours: 0,
        deliveredRows: 0,
    });
    const stash =
        REALM === "poe2"
            ? null
            : await ingestPs(conn, client, {
                  ...opts,
                  rawArchiveDir: opts.rawArchive?.dir,
                  onProgress: async (result) => {
                      await update({
                          pages: result.pages,
                          equipmentObserved: result.equipmentObserved,
                          progressAt: Date.now(),
                      });
                  },
              }).catch(async (error: unknown) => {
                  await failStage("stash", "Live stash capture", error);
                  return null;
              });
    await update({
        stage: "currency",
        failedStages: [...failedStages],
        stashCaughtUp: stash?.drained ?? stash?.caughtUp ?? null,
        progressAt: Date.now(),
    });
    // An hour is whole once a later hour's page has been read, whatever the time is now.
    const stashBeforeHour = opts.spool
        ? Math.floor(opts.spool.position.capturedAt / 3_600_000) * 3600
        : undefined;
    const currency =
        opts.currency === false
            ? []
            : await ingestCx(conn, client, {
                  catchUp: (opts.currencyHours ?? 1) > 1,
                  maxHours: opts.currencyHours,
                  fromHour: opts.currencyFromHour,
                  league: opts.league,
                  archiveDir: opts.exchangeArchive?.dir,
                  onProgress: async (result) => {
                      await update({ currencyNextHour: result.nextHour, progressAt: Date.now() });
                  },
              }).catch(async (error: unknown) => {
                  await failStage("currency", "Currency capture", error);
                  return [];
              });
    if (REALM !== "poe2") {
        await update({ stage: "stash", failedStages: [...failedStages], progressAt: Date.now() });
        const limitPages = reclassifyAllowance(Math.min(opts.pages, 5));
        // A checkpoint of a large database takes tens of seconds, so look for work first.
        const pending =
            limitPages > 0 &&
            (await hasPendingReclassification(conn, {
                realm: REALM ?? "pc",
                league: opts.league ?? "all",
                completedBefore: stashBeforeHour,
            }).catch(async (error: unknown) => {
                await failStage("stash", "Archived equipment replay", error);
                return false;
            }));
        // Release capture indexes before replay publication loads its own indexes.
        const checkpointed =
            pending &&
            (await conn.run("CHECKPOINT").then(
                () => true,
                async (error: unknown) => {
                    await failStage("stash", "Capture database checkpoint", error);
                    return false;
                },
            ));
        if (checkpointed) {
            await reclassifyArchivedEquipment(conn, {
                realm: REALM ?? "pc",
                league: opts.league ?? "all",
                limitPages,
                completedBefore: stashBeforeHour,
                equipmentDiagnostics: opts.equipmentDiagnostics,
                rawArchiveDir: opts.spool?.dir,
            })
                .then(async (result) => {
                    spendReclassifyAllowance(result.pages);
                    if (result.pages)
                        console.log(
                            `reclassified ${result.pages} archived equipment pages; completed hours=${result.completedHours.join(",") || "none"}; pending=${result.pending}`,
                        );
                    await update({ progressAt: Date.now() });
                })
                .catch((error: unknown) => failStage("stash", "Archived equipment replay", error));
        }
    }
    await update({ stage: "delivery", failedStages: [...failedStages], progressAt: Date.now() });
    await flushCheckpoints(conn).catch((error: unknown) =>
        failStage("delivery", "Checkpoint delivery", error),
    );
    const delivered = await (opts.currency === false
        ? Promise.resolve(undefined)
        : exchangeCapturedBeforeHour(conn)
    )
        .then((exchangeBeforeHour) =>
            flushRollups(conn, {
                ...opts,
                stashBeforeHour,
                exchangeBeforeHour,
                // A sale's status keeps changing for days, so unset, every cycle resends each
                // delivered hour that changed.
                redeliverAfterMinutes: Number(process.env.PS_REDELIVER_MINUTES) || 0,
                onBatch: async () => {
                    await update({ progressAt: Date.now() });
                },
                // An equipment hour's windows scan a day of observations, and committed updates
                // held in memory until a checkpoint leave less of the limit for them. On a large
                // database a checkpoint rewrites tens of gigabytes, so, as after a replay batch,
                // it runs only once those updates pass a quarter of the limit.
                beforeEquipment: async () => {
                    const started = performance.now();
                    await heldUpdates(conn)
                        .then(async ({ held, limit }) => {
                            if (!holdsTooManyUpdates(held, limit)) return;
                            await conn.run("CHECKPOINT");
                            console.log(
                                `checkpointed ${(held / 1024 ** 3).toFixed(1)} GiB of held updates before equipment rollups in ${((performance.now() - started) / 1000).toFixed(1)} s`,
                            );
                        })
                        .catch((error: unknown) =>
                            failStage("delivery", "Checkpoint before equipment rollups", error),
                        );
                },
                onProgress: async (hours, rows) => {
                    await update({
                        deliveredHours: hours,
                        deliveredRows: rows,
                        progressAt: Date.now(),
                    });
                },
            }),
        )
        .catch(async (error: unknown) => {
            await failStage("delivery", "Rollup delivery", error);
            return null;
        });
    if (opts.leagues && Date.now() - leaguesDeliveredAt >= LEAGUE_INTERVAL_MS) {
        await deliverLeagues(client).then(
            () => {
                leaguesDeliveredAt = Date.now();
            },
            (error: unknown) => failStage("delivery", "League list delivery", error),
        );
    }
    // Archive failures report as delivery so workers need no receiver schema change.
    if (opts.archive?.keepHours !== undefined && stashBeforeHour !== undefined) {
        await archiveBehindStream(conn, {
            dir: opts.archive.dir,
            keepHours: opts.archive.keepHours,
            streamHour: stashBeforeHour,
            maxHours: ARCHIVE_HOURS_PER_CYCLE,
        }).then(
            async (result) => {
                if (result.hours.length)
                    console.log(
                        `archived ${result.hours.join(", ")}: ${JSON.stringify(result.rows)}`,
                    );
                await reconcileArchived(conn, result.rows);
            },
            async (error: unknown) => {
                // Hours archived before the failure are gone; read the tables again.
                invalidateListingState(conn);
                invalidateEquipmentState(conn);
                await failStage("delivery", "Archive", error);
            },
        );
    } else if (
        opts.archive &&
        (archiveBacklog || Date.now() - archiveCheckedAt >= ARCHIVE_INTERVAL_MS)
    ) {
        archiveCheckedAt = Date.now();
        await archiveOldData(conn, opts.archive).then(
            async (result) => {
                archiveBacklog = result.days.length > 0;
                if (archiveBacklog)
                    console.log(
                        `archived ${result.days.join(", ")}: ${JSON.stringify(result.rows)}`,
                    );
                await reconcileArchived(conn, result.rows);
            },
            async (error: unknown) => {
                invalidateListingState(conn);
                invalidateEquipmentState(conn);
                await failStage("delivery", "Archive", error);
            },
        );
    }
    if (opts.spool && opts.rawRetention) {
        await pruneReplayedStash(conn, opts.spool.dir, opts.rawRetention).then(
            ({ files, bytes }) => {
                if (files) console.log(`raw retention: removed ${files} files, ${bytes} bytes`);
            },
            (error: unknown) => failStage("delivery", "Raw stash retention", error),
        );
    }
    const rawArchives = [
        { name: "Raw page archive", archive: opts.rawArchive },
        { name: "Exchange digest archive", archive: opts.exchangeArchive },
    ].flatMap(({ name, archive }) => (archive ? [{ name, archive }] : []));
    if (rawArchives.length) {
        if (rawMaintenanceError !== undefined) {
            const error = rawMaintenanceError;
            rawMaintenanceError = undefined;
            await failStage("delivery", "Raw archive", error);
        }
        if (!rawMaintenanceRunning) {
            rawMaintenanceRunning = true;
            void (async () => {
                // One archive's failure must not stop the other's sealing and upload.
                for (const { name, archive } of rawArchives) {
                    await maintainRawArchive(archive).then(
                        (result) => {
                            if (result.sealed.length || result.uploaded)
                                console.log(
                                    `${name}: sealed ${result.sealed.join(", ") || "none"}; uploaded ${result.uploaded}`,
                                );
                        },
                        (error: unknown) => {
                            rawMaintenanceError ??= new Error(`${name} failed`, { cause: error });
                        },
                    );
                }
                rawMaintenanceRunning = false;
            })();
        }
    }
    await update({
        stage: null,
        failedStages: [...failedStages],
        state: errors.length ? "error" : "idle",
        completedAt: Date.now(),
        ...(errors.length ? {} : { lastSuccessAt: Date.now() }),
    });
    if (errors.length)
        throw new AggregateError(
            errors,
            "One or more pipeline stages failed; committed data and pending deliveries are retained.",
        );
    return { stash, currency, delivered };
}
