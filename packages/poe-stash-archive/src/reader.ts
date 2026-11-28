import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compose } from "node:stream";
import { createZstdDecompress } from "node:zlib";
import { unpackLines } from "./codec.ts";
import { type ArchiveRecord, assertHour, inspectLine, type StashPage, utcHour } from "./format.ts";
import {
    type ArchiveLocation,
    expandFrame,
    frameStream,
    isLegacyHour,
    loadManifest,
    openSource,
    type ReadOptions,
    utf8Lines,
} from "./io.ts";

/** Returns the exact captured lines, excluding the LF delimiter. */
export async function* readArchiveLines(source: ArchiveLocation, options: ReadOptions = {}) {
    if (options.from) assertHour(options.from);
    if (options.to) assertHour(options.to);
    if (isLegacyHour(source)) {
        const stream = compose(await openSource(source, options.fetch), createZstdDecompress());
        for await (const line of utf8Lines(stream, true)) {
            const hour = utcHour(inspectLine(line).capturedAt);
            if ((!options.from || hour >= options.from) && (!options.to || hour <= options.to))
                yield line;
        }
        return;
    }
    const manifest = await loadManifest(source, options.fetch);
    const tmp = await mkdtemp(join(options.tempDir ?? tmpdir(), "poe-stash-read-"));
    const history = join(tmp, "packed");
    let offset = 0;
    try {
        for (const frame of manifest.frames) {
            if (options.to && frame.hour > options.to) break;
            await expandFrame(
                await frameStream(source, frame, options.fetch),
                frame,
                history,
                offset,
            );
            if (!options.from || frame.hour >= options.from) {
                const file = await open(history, "r");
                try {
                    for (const line of unpackLines(file.fd, offset, frame)) {
                        if (utcHour(inspectLine(line).capturedAt) !== frame.hour)
                            throw new Error("Page outside archive hour");
                        yield line;
                    }
                } finally {
                    await file.close();
                }
            }
            offset += frame.packedBytes;
        }
    } finally {
        await rm(tmp, { recursive: true, force: true });
    }
}

export async function* readArchive<Page = StashPage>(
    source: ArchiveLocation,
    options?: ReadOptions,
): AsyncGenerator<ArchiveRecord<Page>> {
    for await (const line of readArchiveLines(source, options)) {
        const { capturedAt, cursor, page } = JSON.parse(line) as ArchiveRecord<Page>;
        yield { capturedAt, cursor, page };
    }
}
