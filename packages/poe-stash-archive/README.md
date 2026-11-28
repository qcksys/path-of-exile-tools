# Path of Exile stash archive

Read and write complete public stash pages with Node.js 26.13 or later. Each captured page keeps its timestamp, requested cursor, and the original upstream fields. Repeated items share storage across the hours of one UTC day.

Install the client and CLI from the package tarball with `vp add ./qcksys-poe-stash-archive-0.1.0.tgz`. Run `vp exec poe-stash-archive --help` to see the commands.

## TypeScript

```ts
import { readArchive, writeArchive } from "@qcksys/poe-stash-archive";

const snapshot = await writeArchive("./capture", [{
    capturedAt: Date.UTC(2026, 0, 1, 14),
    cursor: null,
    page: { next_change_id: "next-cursor", stashes: [] },
}]);

for await (const { capturedAt, cursor, page } of readArchive(snapshot)) {
    console.log(new Date(capturedAt), cursor, page.next_change_id, page.stashes.length);
}
```

`writeArchive` takes an iterable or async iterable of records in capture order from one UTC day. It publishes a new directory after verification and returns the path to its last snapshot. It also accepts original captured NDJSON lines, including their page checksums, for byte-exact imports. `readArchiveLines` returns those original lines without their LF delimiters. Supply `{ from, to }` to either reader to select inclusive UTC hours, for example `2026-01-01T14`.

To read a shared archive, pass the HTTPS URL of a snapshot instead of a local path. Host its referenced frames beside it. The reader also accepts existing local or HTTPS `.ndjson.zst` hourly files. A private origin can supply its own authenticated `fetch` in the read options.

## CLI

```sh
poe-stash-archive write ./capture --input pages.ndjson
poe-stash-archive verify ./capture/14.stash-v1.json
poe-stash-archive read ./capture/14.stash-v1.json > replay.ndjson
poe-stash-archive read https://archive.example/2026/01/01/14.stash-v1.json --from 2026-01-01T14
```

Each input line can be an object with `capturedAt`, `cursor`, and `page`, or a captured line with its existing `sha256`. With no `--input`, the writer reads stdin. Its output is the snapshot path. The reader writes NDJSON to stdout. Verification exhausts the decoder and prints the verified page count. Writers can use `--threads N` with a local `zstd` executable for multithreaded compression.

From a source checkout, run `vp run @poe-tools/api-client#build` followed by `vp run @qcksys/poe-stash-archive#build`. Run the CLI with `vp node packages/poe-stash-archive/dist/cli.mjs`. To distribute an installable tarball, use `vp env exec -- pnpm --filter @qcksys/poe-stash-archive pack`. The tarball includes the CLI, JavaScript module and TypeScript declarations and has no runtime package dependencies.

## Incremental writers

`appendArchiveHour(directory, utcHour, records, { stateDir, threads })` publishes a completed hour immediately. Give one archive sequence its own persistent `stateDir`, and use a different output directory for each UTC day. Pass the same state directory when the day changes. The writer resets its index and releases the previous day's packed history. Repeating a committed hour checks its input against the existing frame. New hours must follow the last committed hour. Gaps between capture hours are supported.

The index and active packed history are local working files. Put them on a writable SSD with capacity for the day's packed bytes, the item index and temporary files. Distribute the snapshot JSON and referenced zstd files. The standalone writer removes its working state when it finishes. Readers use temporary disk for the packed frames through the requested hour and release it when the iterator closes. Set `tempDir` to select the disk.

An incremental writer can set `indexDir` to store its SQLite index on a separate SSD. Use the same index directory for each append to that archive sequence.

## Version 1 format


- A snapshot is UTF-8 JSON named `HH.stash-v1.json`. Its `format` is `poe-stash-v1`, its `day` is a UTC date in `YYYY-MM-DD` form, and `frames` lists the committed hours in ascending order through this snapshot.
- Each descriptor contains `hour` in `YYYY-MM-DDTHH` form, `pages`, `rawBytes`, `rawSha256`, `packedBytes`, `bytes`, and `sha256`. The two hashes are lowercase hexadecimal SHA-256 over the reconstructed NDJSON and the compressed object respectively. `bytes` is the compressed length. Each object is named `HH-<sha256>.zst`.
- Decompress each object with zstd and concatenate its packed bytes in manifest order. Offsets start at zero for this snapshot's UTC day. Missing hours contribute zero bytes. Every nonzero byte is literal. A zero byte introduces two positive unsigned little-endian base-128 integers, distance then length. Each byte carries seven low-order bits and uses its high bit to indicate continuation. Values and offsets must fit a safe integer.
- At marker offset `m`, emit `length` bytes from the packed stream beginning at `m - distance`. The referenced region must lie entirely before the marker and consist of literal bytes. Writers reference earlier copies of whole serialized item objects. Raw JSON encodes NUL inside strings as an escape, so a NUL byte is available as the marker.
- The reconstructed stream contains one UTF-8 JSON record per LF, including a final LF. The capture envelope has the form `{"capturedAt":...,"cursor":...,"sha256":"...","page":...}`. The page hash covers the exact UTF-8 JSON bytes of the final `page` value. `capturedAt` is Unix time in milliseconds. `cursor` is the requested change ID or null.
- Verify the compressed size and hash, expanded packed size, and per-page checksum. On completing a frame, verify its raw byte count, page count and raw SHA-256. Earlier snapshots remain valid when later hours are published.
