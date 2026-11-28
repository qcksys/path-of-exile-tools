#!/usr/bin/env node
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";
import { type ArchiveRecord, readArchiveLines, writeArchive } from "./index.ts";
import { utf8Lines } from "./io.ts";

const help = `Usage:
  poe-stash-archive write <new-directory> [--input records.ndjson] [--threads N]
  poe-stash-archive read <manifest-path-or-url> [--from YYYY-MM-DDTHH] [--to YYYY-MM-DDTHH]
  poe-stash-archive verify <manifest-path-or-url>

write reads one UTC day of ordered NDJSON from a file or stdin and prints the manifest path.
read writes the original captured NDJSON to stdout. verify checks the archive and prints its page count.`;

async function* inputRecords(path?: string) {
    const input = path ? createReadStream(path) : process.stdin;
    for await (const text of utf8Lines(input, false)) {
        const line = text.endsWith("\r") ? text.slice(0, -1) : text;
        const parsed = JSON.parse(line) as ArchiveRecord & { sha256?: string };
        yield parsed.sha256 === undefined ? parsed : line;
    }
}

async function main() {
    const { positionals, values } = parseArgs({
        allowPositionals: true,
        options: {
            input: { type: "string" },
            threads: { type: "string" },
            from: { type: "string" },
            to: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help) {
        console.log(help);
        return;
    }
    const [command, target] = positionals;
    if (positionals.length !== 2 || !target) throw new Error(help);
    if (command === "write") {
        console.log(
            await writeArchive(target, inputRecords(values.input), {
                threads: values.threads === undefined ? 1 : Number(values.threads),
            }),
        );
    } else if (command === "read" || command === "verify") {
        const lines = readArchiveLines(target, { from: values.from, to: values.to });
        if (command === "read") {
            await pipeline(
                lines,
                async function* (records) {
                    for await (const line of records) yield `${line}\n`;
                },
                process.stdout,
            );
        } else {
            let pages = 0;
            for await (const _ of lines) pages++;
            console.log(JSON.stringify({ pages }));
        }
    } else throw new Error(help);
}

main().catch((error: Error) => {
    console.error(error.message);
    process.exitCode = 1;
});
