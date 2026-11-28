import { appendArchiveHour } from "@qcksys/poe-stash-archive";
import { sealedRawLines } from "./raw-archive.ts";

const [file, directory, stateDir, hour, threads] = process.argv.slice(2);
if (!file || !directory || !stateDir || !hour || !threads)
    throw new Error(
        "Expected source file, archive directory, writer state, UTC hour and thread count",
    );
await appendArchiveHour(directory, hour, sealedRawLines(file), {
    stateDir,
    indexDir: process.env.PS_RAW_DEDUP_INDEX_DIR,
    threads: Number(threads),
});
