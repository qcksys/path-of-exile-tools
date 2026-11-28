#!/usr/bin/env node
import type { RateLimitInfo } from "@poe-tools/api-client";
import { Command, positiveInteger, runCli } from "@poe-tools/cli";

const program = new Command();
program
    .name("poe-stash-ps")
    .description("Public-stash (psapi) ingestor → local DuckDB → hourly summaries to poe.boats")
    .showHelpAfterError();

program
    .command("probe-replay")
    .description(
        "Read-only comparison of full and selected-field stash hashes across following pages.",
    )
    .requiredOption("--day <date>", "sample UTC date (YYYY-MM-DD)")
    .requiredOption("-l, --league <name>", "checkpoint capture scope, including 'all'")
    .option("--pages <n>", "maximum pages to inspect (1–25)", positiveInteger, 5)
    .action(async (opts) => {
        const { probeSample, checkpointRange } = await import("#src/ps/checkpoints.ts");
        const { createPoeClient, REALM } = await import("#src/shared/auth.ts");
        const to = new Date(Date.parse(`${opts.day}T00:00:00Z`) + 86_400_000)
            .toISOString()
            .slice(0, 10);
        const result = await probeSample(
            createPoeClient(),
            checkpointRange(opts.league, opts.day, to, REALM),
            { pages: Number(opts.pages) },
        );
        console.log(JSON.stringify(result));
        if (result.status !== "selected-fields-matched")
            throw new Error(
                "Original selected-field fingerprints were not all found within the probe; market history was not changed.",
            );
    });

program
    .command("validate-replay")
    .description(
        "Compare one saved daily response with a fresh fetch; never changes listings or prices.",
    )
    .requiredOption("--day <date>", "sample UTC date (YYYY-MM-DD)")
    .requiredOption("-l, --league <name>", "checkpoint capture scope, including 'all'")
    .action(async (opts) => {
        const { validateSample, checkpointRange } = await import("#src/ps/checkpoints.ts");
        const { createPoeClient, REALM } = await import("#src/shared/auth.ts");
        const to = new Date(Date.parse(`${opts.day}T00:00:00Z`) + 86_400_000)
            .toISOString()
            .slice(0, 10);
        const result = await validateSample(
            createPoeClient(),
            checkpointRange(opts.league, opts.day, to, REALM),
        );
        console.log(JSON.stringify(result));
        if (result.status !== "matched")
            throw new Error("Daily replay sample did not match; market history was not changed.");
    });

program
    .command("capture-status")
    .description(
        "Show retained raw capture counts and compressed storage size; stop the worker before opening its database.",
    )
    .action(async () => {
        const { captureArchiveStatus } = await import("#src/ps/capture-archive.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const db = await openDb();
        try {
            console.log(JSON.stringify(await captureArchiveStatus(db.conn)));
        } finally {
            await db.close();
        }
    });

program
    .command("flush-checkpoints")
    .description(
        "Retry durable cursor metadata and daily sample delivery without changing market history.",
    )
    .action(async () => {
        const { flushCheckpoints } = await import("#src/ps/checkpoints.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const db = await openDb();
        try {
            console.log({ delivered: await flushCheckpoints(db.conn) });
        } finally {
            await db.close();
        }
    });

program
    .command("inspect")
    .description(
        "Read up to five stash pages and report sanitized modifier metadata coverage; no database or summary writes.",
    )
    .option("-p, --pages <n>", "pages to inspect (maximum five)", positiveInteger, 1)
    .option("-c, --cursor <id>", "starting cursor; omission reads the oldest available page")
    .action(async (opts) => {
        const { createPoeClient, REALM } = await import("#src/shared/auth.ts");
        const { inspectPublicStashes } = await import("#src/ps/inspect.ts");
        for await (const result of inspectPublicStashes(createPoeClient().public, {
            pages: opts.pages,
            cursor: opts.cursor,
            realm: REALM,
        }))
            console.log(JSON.stringify(result, null, 2));
    });

program
    .command("ingest")
    .description("Walk N pages of psapi, upsert listings, learn basemap, extract mod signatures.")
    .option("-p, --pages <n>", "number of pages to fetch", positiveInteger, 3)
    .option("-c, --cursor <id>", "explicit cursor (overrides saved); seed once, then omit")
    .option("-l, --league <name>", "season to capture (use a separate database per season)", "all")
    .action(async (opts) => {
        const { ingestPs } = await import("#src/ps/ingest.ts");
        const { createPoeClient } = await import("#src/shared/auth.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const { parseLeagueFilter } = await import("#src/shared/leagues.ts");
        const db = await openDb();
        try {
            const client = createPoeClient();
            const result = await ingestPs(db.conn, client, {
                pages: Number(opts.pages),
                cursor: opts.cursor,
                league: parseLeagueFilter(opts.league),
            });
            const top = [...result.leagues.entries()]
                .sort((a, b) => b[1].stashes - a[1].stashes)
                .slice(0, 5)
                .map(([l, v]) => `${l}:${v.stashes}/${v.items}`)
                .join(" ");
            console.log(
                `done — pages=${result.pages} stashes=${result.stashes} ` +
                    `(public=${result.publicStashes}) ins=${result.inserted} ` +
                    `upd=${result.updated} rem=${result.removed} equipment=${result.equipmentObserved}\nleagues: ${top}`,
            );
        } finally {
            await db.close();
        }
    });

program
    .command("rollup")
    .description("Aggregate captured listings into the hourly summary and POST to poe.boats.")
    .option(
        "-h, --hour <unixhour>",
        "unix-hour to roll up (defaults to previous completed hour)",
        positiveInteger,
    )
    .option("-l, --league <name>", "limit to one league, or 'all' (default: all)", "all")
    .option("--dry-run", "print summary; do not POST")
    .action(async (opts) => {
        const { rollupPs } = await import("#src/ps/rollup.ts");
        const { rollupEquipment } = await import("#src/ps/equipment-rollup.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const { parseLeagueFilter } = await import("#src/shared/leagues.ts");
        const db = await openDb();
        try {
            const options = {
                hour: opts.hour ? Number(opts.hour) : undefined,
                league: parseLeagueFilter(opts.league),
                dryRun: !!opts.dryRun,
            };
            await rollupPs(db.conn, options);
            await rollupEquipment(db.conn, options);
        } finally {
            await db.close();
        }
    });

program
    .command("basemap")
    .description("Rebuild icon_basemap from identified uniques already in the DB.")
    .action(async () => {
        const { rebuildBasemap } = await import("#src/ps/basemap-rebuild.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const db = await openDb();
        try {
            await rebuildBasemap(db.conn);
        } finally {
            await db.close();
        }
    });

program
    .command("cursor")
    .description("Inspect or set the saved psapi cursor.")
    .option("--set <id>", "overwrite saved cursor")
    .action(async (opts) => {
        const { getCursor, setCursor } = await import("#src/shared/cursor.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const db = await openDb();
        try {
            if (opts.set) {
                await setCursor(db.conn, "psapi", opts.set);
                console.log(`psapi cursor set to ${opts.set.slice(0, 16)}…`);
            } else {
                const c = await getCursor(db.conn, "psapi");
                console.log(c ? `psapi cursor: ${c}` : "psapi cursor: <unset>");
            }
        } finally {
            await db.close();
        }
    });

program
    .command("prune")
    .description(
        "Trim local ps_listing to a row cap and/or age cap. Remote summaries are unaffected.",
    )
    .option(
        "--max-rows <n>",
        "target row cap; active listings and sale evidence are kept",
        process.env.PS_LOCAL_MAX_ROWS,
    )
    .option(
        "--keep-days <n>",
        "drop rows last seen older than this (default $PS_LOCAL_KEEP_DAYS or 30)",
        process.env.PS_LOCAL_KEEP_DAYS,
    )
    .option("--dry-run", "report what would be deleted; make no changes")
    .action(async (opts) => {
        const { openDb } = await import("#src/shared/db.ts");
        const { prune } = await import("#src/shared/prune.ts");
        const db = await openDb();
        try {
            const result = await prune(db.conn, {
                maxRows: Number(opts.maxRows ?? process.env.PS_LOCAL_MAX_ROWS ?? 2_000_000),
                keepDays: Number(opts.keepDays ?? process.env.PS_LOCAL_KEEP_DAYS ?? 30),
                dryRun: !!opts.dryRun,
            });
            console.log(
                `prune${opts.dryRun ? " (dry-run)" : ""}: ` +
                    `before=${result.beforeRows} ageDrop=${result.droppedByAge} ` +
                    `capDrop=${result.droppedByCap} after=${result.afterRows} ` +
                    `hourlyDrop=${result.droppedHourlyRows} ` +
                    `equipmentDrop=${result.equipment.listings} equipmentHourlyDrop=${result.equipment.hourlyRows}`,
            );
        } finally {
            await db.close();
        }
    });

program
    .command("compact")
    .description(
        "Copy a stopped worker's database into a new file in the current DuckDB storage format, keeping only live rows, and check that every table matches.",
    )
    .argument("<source>", "database file to copy; nothing else may have it open")
    .argument("<target>", "new database file to write")
    .option("--memory-limit <size>", "DuckDB memory limit for the copy", "4GB")
    .option("--threads <n>", "DuckDB threads for the copy", "4")
    .action(async (source: string, target: string, opts) => {
        const { compactDatabase } = await import("#src/shared/compact.ts");
        const result = await compactDatabase(source, target, {
            memoryLimit: opts.memoryLimit,
            threads: opts.threads,
        });
        console.log(JSON.stringify(result, null, 2));
    });

program
    .command("archive")
    .description(
        "Move whole UTC days older than $PS_ARCHIVE_KEEP_DAYS (default 30), or while the database exceeds $PS_ARCHIVE_MAX_GB (default 100), to zstd Parquet files in $PS_ARCHIVE_DIR.",
    )
    .option("--days <n>", "most days to archive in this run", positiveInteger, 1)
    .action(async (opts) => {
        const { archiveOldData, archiveSettings } = await import("#src/shared/archive.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const settings = archiveSettings();
        if (!settings) throw new Error("Set PS_ARCHIVE_DIR to the archive directory.");
        const db = await openDb();
        try {
            const result = await archiveOldData(db.conn, {
                ...settings,
                maxDays: Number(opts.days),
            });
            console.log(JSON.stringify(result));
        } finally {
            await db.close();
        }
    });

program
    .command("raw-archive")
    .description(
        "Seal finished hours of raw pages and exchange digests in $PS_RAW_ARCHIVE_DIR and upload unsent hours to B2.",
    )
    .action(async () => {
        const { exchangeArchiveOptions, maintainRawArchive, rawArchiveSettings } = await import(
            "#src/ps/raw-archive.ts"
        );
        const settings = rawArchiveSettings();
        if (!settings) throw new Error("Set PS_RAW_ARCHIVE_DIR to the raw page archive directory.");
        console.log(
            JSON.stringify({
                pages: await maintainRawArchive(settings),
                exchange: await maintainRawArchive(exchangeArchiveOptions(settings)),
            }),
        );
    });

program
    .command("raw-verify")
    .description("Replay sealed raw pages, checking every file and page checksum.")
    .option("--from <hour>", "first UTC hour, YYYY-MM-DDTHH")
    .option("--to <hour>", "last UTC hour, YYYY-MM-DDTHH")
    .option("--exchange", "replay the exchange digest archive instead of stash pages")
    .action(async (opts) => {
        const { exchangeArchiveOptions, replayRawArchive, rawArchiveSettings } = await import(
            "#src/ps/raw-archive.ts"
        );
        const settings = rawArchiveSettings();
        if (!settings) throw new Error("Set PS_RAW_ARCHIVE_DIR to the raw page archive directory.");
        const { dir } = opts.exchange ? exchangeArchiveOptions(settings) : settings;
        let pages = 0;
        let first: number | undefined;
        let last: number | undefined;
        for await (const record of replayRawArchive(dir, opts)) {
            pages++;
            first ??= record.capturedAt;
            last = record.capturedAt;
        }
        console.log(
            JSON.stringify({
                pages,
                first: first && new Date(first).toISOString(),
                last: last && new Date(last).toISOString(),
            }),
        );
    });

program
    .command("capture")
    .description(
        "Fetch psapi pages into $PS_RAW_ARCHIVE_DIR without a database, sealing and uploading finished hours; a worker with PS_SEPARATE_CAPTURE reads them.",
    )
    .action(async () => {
        const { createPoeClient, REALM } = await import("#src/shared/auth.ts");
        if (REALM === "poe2") throw new Error("PoE 2 has no public stash stream to capture.");
        const { rawArchiveSettings } = await import("#src/ps/raw-archive.ts");
        const archive = rawArchiveSettings();
        if (!archive) throw new Error("Set PS_RAW_ARCHIVE_DIR to the raw page archive directory.");
        const { runCapture } = await import("#src/ps/capture.ts");
        const { createStatusReporter } = await import("#src/shared/status.ts");
        const status = createStatusReporter({
            workerId: `${process.env.INGEST_WORKER_ID || `${REALM ?? "pc"}`}-capture`,
            realm: REALM ?? "pc",
            league: "all",
        });
        const stop = new AbortController();
        process.once("SIGTERM", () => stop.abort());
        process.once("SIGINT", () => stop.abort());
        let rateLimit: RateLimitInfo | undefined;
        const client = createPoeClient({
            onRateLimit: (info) => {
                rateLimit = info;
            },
        });
        const { captureLeaseSettings, createHomeLease, createLeaseApi } = await import(
            "#src/ps/capture-lease.ts"
        );
        const leaseSettings = captureLeaseSettings();
        const api = leaseSettings && createLeaseApi(leaseSettings);
        if (api && leaseSettings?.role === "fallback") {
            const { runFallbackCapture } = await import("#src/ps/capture-fallback.ts");
            await runFallbackCapture(client, {
                dir: archive.dir,
                api,
                realm: REALM,
                signal: stop.signal,
                onStatus: status.update,
                rateLimit: () => rateLimit,
            });
        } else {
            const lease = api && createHomeLease({ api, dir: archive.dir });
            const renewing = lease?.run(stop.signal);
            await runCapture(client, {
                archive,
                realm: REALM,
                signal: stop.signal,
                onStatus: status.update,
                rateLimit: () => rateLimit,
                lease,
            });
            await renewing;
        }
        await status.close();
        // A seal in progress restarts from its spool, and must not hold up the replacement.
        process.exit(0);
    });

program
    .command("process")
    .description("Ingest, evaluate sales, and retry all pending completed hours.")
    .option("-p, --pages <n>", "maximum stash pages per cycle", positiveInteger, 50)
    .option("-l, --league <name>", "season to capture", "all")
    .option("-c, --cursor <id>", "initial stash cursor; applied only on the first cycle")
    .option("--no-currency", "skip the currency exchange source")
    .option(
        "--currency-from-hour <unix>",
        "initial exchange hour for a new currency cursor",
        positiveInteger,
    )
    .option("--currency-hours <n>", "maximum exchange hours per cycle", positiveInteger, 1)
    .option(
        "--raw-from <hour>",
        "with PS_SEPARATE_CAPTURE, the UTC hour (YYYY-MM-DDTHH) a new database starts reading the raw archive; default, after everything archived",
        process.env.PS_RAW_FROM,
    )
    .option("--watch", "continue processing every minute; Ctrl+C to stop")
    .action(async (opts) => {
        const { runPipeline } = await import("#src/pipeline.ts");
        const { createPoeClient } = await import("#src/shared/auth.ts");
        const { getCursor } = await import("#src/shared/cursor.ts");
        const { openDb, TransactionRollbackError } = await import("#src/shared/db.ts");
        const { parseLeagueFilter } = await import("#src/shared/leagues.ts");
        const { exitAfterRollbackFailure, watchCycles } = await import("#src/shared/watch.ts");
        const db = await openDb();
        const client = createPoeClient();
        const { REALM } = await import("#src/shared/auth.ts");
        const { archiveSettings } = await import("#src/shared/archive.ts");
        const archive = archiveSettings();
        const { exchangeArchiveOptions, rawArchiveSettings } = await import(
            "#src/ps/raw-archive.ts"
        );
        const rawArchive = rawArchiveSettings();
        const separateCapture = process.env.PS_SEPARATE_CAPTURE === "true";
        if (separateCapture && !rawArchive)
            throw new Error("PS_SEPARATE_CAPTURE needs PS_RAW_ARCHIVE_DIR.");
        const pruneRaw = process.env.PS_RAW_PRUNE_REPLAYED === "true";
        if (pruneRaw && (!separateCapture || !rawArchive?.b2))
            throw new Error(
                "PS_RAW_PRUNE_REPLAYED needs separate stash capture and a configured B2 archive.",
            );
        const { createStatusReporter } = await import("#src/shared/status.ts");
        const { createEquipmentDiagnosticsLoader } = await import(
            "#src/ps/equipment-diagnostics-request.ts"
        );
        const loadEquipmentDiagnostics = createEquipmentDiagnosticsLoader({
            statusFile: process.env.INGEST_STATUS_FILE,
            realm: REALM ?? "pc",
            league: opts.league,
        });
        const status = createStatusReporter({
            workerId: process.env.INGEST_WORKER_ID || `${REALM ?? "pc"}:${opts.league}`,
            realm: REALM ?? "pc",
            league: opts.league,
        });
        let cursor = opts.cursor;
        const stop = new AbortController();
        const shutdown = () => stop.abort();
        process.once("SIGTERM", shutdown);
        process.once("SIGINT", shutdown);
        try {
            const spool =
                separateCapture && rawArchive
                    ? await (await import("#src/ps/capture.ts")).openCaptureSource(
                          db.conn,
                          rawArchive.dir,
                          {
                              cursor: opts.cursor,
                              fromHour: opts.rawFrom,
                          },
                      )
                    : undefined;
            const cycle = async () => {
                let rollbackFailed = false;
                try {
                    await status.update({ cycles: status.current.cycles + 1 });
                    const result = await runPipeline(db.conn, client, {
                        pages: Number(opts.pages),
                        league: parseLeagueFilter(opts.league),
                        cursor,
                        currency: opts.currency,
                        currencyHours: Number(opts.currencyHours),
                        archive,
                        // The capture process owns sealing and uploading when it is separate.
                        rawArchive: spool ? undefined : rawArchive,
                        rawRetention: pruneRaw ? rawArchive?.b2 : undefined,
                        // This worker fetches exchange digests, so it always keeps their archive.
                        exchangeArchive: rawArchive && exchangeArchiveOptions(rawArchive),
                        spool,
                        leagues: true,
                        currencyFromHour: (await getCursor(db.conn, "cxapi"))
                            ? undefined
                            : opts.currencyFromHour,
                        onStatus: status.update,
                        equipmentDiagnostics: await loadEquipmentDiagnostics(),
                    });
                    console.log(JSON.stringify(result));
                    return { caughtUp: result.stash?.drained ?? result.stash?.caughtUp ?? true };
                } catch (error) {
                    rollbackFailed = error instanceof TransactionRollbackError;
                    try {
                        await status.update({ state: "error", completedAt: Date.now() });
                    } catch (statusError) {
                        if (!rollbackFailed) throw statusError;
                    }
                    throw error;
                } finally {
                    if (!rollbackFailed && (await getCursor(db.conn, "psapi"))) cursor = undefined;
                }
            };
            if (opts.watch) {
                await watchCycles(cycle, {
                    signal: stop.signal,
                });
            } else await cycle();
        } catch (error) {
            if (error instanceof TransactionRollbackError) {
                // Closing this instance can checkpoint inconsistent state after a failed rollback.
                exitAfterRollbackFailure(error);
            }
            throw error;
        } finally {
            process.removeListener("SIGTERM", shutdown);
            process.removeListener("SIGINT", shutdown);
            await status.close();
            await db.close();
        }
    });

program
    .command("flush")
    .description("Replay pending completed hours, including late mappings and sale corrections.")
    .option("-l, --league <name>", "season to deliver", "all")
    .option("--dry-run", "do not POST or mark delivered")
    .action(async (opts) => {
        const { flushRollups } = await import("#src/pipeline.ts");
        const { openDb } = await import("#src/shared/db.ts");
        const { parseLeagueFilter } = await import("#src/shared/leagues.ts");
        const db = await openDb();
        try {
            console.log(
                await flushRollups(db.conn, {
                    league: parseLeagueFilter(opts.league),
                    dryRun: opts.dryRun,
                }),
            );
        } finally {
            await db.close();
        }
    });

// `compact` only copies a database, so it runs without the worker's credentials and settings.
for (const command of program.commands)
    if (command.name() !== "compact")
        command.hook("preAction", async () => {
            await import("varlock/auto-load");
        });

process.exitCode = await runCli(program);
