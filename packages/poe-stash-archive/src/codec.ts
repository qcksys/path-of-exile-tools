import { createHash } from "node:crypto";
import { readSync } from "node:fs";
import type { StatementSync } from "node:sqlite";
import { type ArchiveFrame, utf8 } from "./format.ts";

const quote = 34;
const itemsKey = Buffer.from('"items"');
const blockSize = 1024 * 1024;

function afterString(bytes: Buffer, at: number) {
    while (++at < bytes.length) {
        if (bytes[at] === quote) return at + 1;
        if (bytes[at] === 92) at++;
    }
    throw new Error("Unterminated JSON string");
}

function afterObject(bytes: Buffer, start: number) {
    let depth = 1;
    for (let at = start + 1; at < bytes.length; at++) {
        const char = bytes[at];
        if (char === quote) at = afterString(bytes, at) - 1;
        else if (char === 123) depth++;
        else if (char === 125 && --depth === 0) return at + 1;
    }
    throw new Error("Unterminated item object");
}

function skipSpace(bytes: Buffer, at: number) {
    while (bytes[at] === 32 || bytes[at] === 9 || bytes[at] === 13) at++;
    return at;
}

function* itemSpans(bytes: Buffer): Generator<[number, number]> {
    for (let at = 0; at < bytes.length; ) {
        const start = bytes.indexOf(quote, at);
        if (start < 0) return;
        at = afterString(bytes, start);
        if (at - start !== itemsKey.length || !bytes.subarray(start, at).equals(itemsKey)) continue;
        let cursor = skipSpace(bytes, at);
        if (bytes[cursor] !== 58) continue;
        cursor = skipSpace(bytes, cursor + 1);
        if (bytes[cursor] !== 91) continue;
        cursor = skipSpace(bytes, cursor + 1);
        while (bytes[cursor] === 123) {
            const end = afterObject(bytes, cursor);
            yield [cursor, end];
            at = end;
            cursor = skipSpace(bytes, end);
            if (bytes[cursor] !== 44) break;
            cursor = skipSpace(bytes, cursor + 1);
        }
    }
}

function putNumber(bytes: number[], value: number) {
    do {
        const low = value % 128;
        value = Math.floor(value / 128);
        bytes.push(value ? low + 128 : low);
    } while (value);
}

export function packLine(
    line: Buffer,
    position: number,
    find: StatementSync,
    insert: StatementSync,
) {
    const parts: Buffer[] = [];
    let literal = 0;
    for (const [start, end] of itemSpans(line)) {
        const key = createHash("sha256").update(line.subarray(start, end)).digest();
        const offset = position + start - literal;
        const found = find.get(key);
        if (!found) {
            insert.run(key, offset);
            continue;
        }
        const distance = offset - Number(found.offset);
        if (!Number.isSafeInteger(distance) || distance <= 0) throw new Error("Invalid item index");
        const ref = [0];
        putNumber(ref, distance);
        putNumber(ref, end - start);
        parts.push(line.subarray(literal, start), Buffer.from(ref));
        position = offset + ref.length;
        literal = end;
    }
    if (!parts.length) return line;
    parts.push(line.subarray(literal));
    return Buffer.concat(parts);
}

function readBytes(fd: number, offset: number, length: number) {
    const buffer = Buffer.allocUnsafe(length);
    for (let n = 0; n < length; ) {
        const count = readSync(fd, buffer, n, length - n, offset + n);
        if (!count) throw new Error("Short read from stash archive history");
        n += count;
    }
    return buffer;
}

/** References address literal bytes in the concatenated packed frames, including earlier hours. */
function* unpack(fd: number, start: number, frame: ArchiveFrame, position?: (at: number) => void) {
    const end = start + frame.packedBytes;
    let at = start;
    let base = start;
    let block: Buffer = Buffer.alloc(0);
    let decoded = 0;
    function refill() {
        if (at < base + block.length) return;
        if (at >= end) throw new Error("Truncated item reference");
        base = at;
        block = readBytes(fd, at, Math.min(blockSize, end - at));
    }
    function number() {
        let value = 0;
        for (let factor = 1; factor <= Number.MAX_SAFE_INTEGER; factor *= 128) {
            refill();
            const b = block[at++ - base]!;
            value += (b % 128) * factor;
            if (!Number.isSafeInteger(value)) break;
            if (b < 128) return value;
        }
        throw new Error("Invalid item reference integer");
    }
    while (at < end) {
        refill();
        const marker = block.indexOf(0, at - base);
        const stop = base + (marker < 0 ? block.length : marker);
        if (stop > at) {
            decoded += stop - at;
            if (decoded > frame.rawBytes)
                throw new Error("Decoded frame exceeds its declared size");
            position?.(at);
            yield block.subarray(at - base, stop - base);
            at = stop;
        }
        if (marker < 0) continue;
        const address = at++;
        const source = address - number();
        const length = number();
        if (
            source < 0 ||
            length < 1 ||
            length > address - source ||
            length > frame.rawBytes - decoded
        )
            throw new Error("Item reference outside earlier literal data");
        for (let n = 0; n < length; n += blockSize) {
            const bytes = readBytes(fd, source + n, Math.min(blockSize, length - n));
            if (bytes.includes(0)) throw new Error("Item reference contains another reference");
            position?.(source + n);
            yield bytes;
        }
        decoded += length;
    }
    if (decoded !== frame.rawBytes) throw new Error("Decoded frame length mismatch");
}

export function* unpackLines(
    fd: number,
    start: number,
    frame: ArchiveFrame,
    rebuild?: StatementSync,
) {
    const digest = createHash("sha256");
    let pages = 0;
    let parts: Buffer[] = [];
    let addresses: number[] = [];
    let source = 0;
    const position = rebuild
        ? (at: number) => {
              source = at;
          }
        : undefined;
    for (const bytes of unpack(fd, start, frame, position)) {
        digest.update(bytes);
        let first = 0;
        for (let nl = bytes.indexOf(10); nl >= 0; nl = bytes.indexOf(10, first)) {
            parts.push(bytes.subarray(first, nl));
            const line = Buffer.concat(parts);
            if (rebuild) {
                addresses.push(source + first);
                let part = 0;
                let partStart = 0;
                for (const [begin, end] of itemSpans(line)) {
                    while (begin >= partStart + parts[part]!.length)
                        partStart += parts[part++]!.length;
                    const offset = addresses[part]! + begin - partStart;
                    const item = line.subarray(begin, end);
                    if (
                        offset + item.length <= start + frame.packedBytes &&
                        readBytes(fd, offset, item.length).equals(item)
                    )
                        rebuild.run(createHash("sha256").update(item).digest(), offset);
                }
                addresses = [];
            }
            yield utf8.decode(line);
            pages++;
            parts = [];
            first = nl + 1;
        }
        if (first < bytes.length) {
            parts.push(bytes.subarray(first));
            if (rebuild) addresses.push(source + first);
        }
    }
    if (parts.length || pages !== frame.pages || digest.digest("hex") !== frame.rawSha256)
        throw new Error("Reconstructed stash archive checksum or page count mismatch");
}
