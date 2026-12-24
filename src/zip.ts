import { crcTable } from './internal/crc32.js';
import { directoryPlan, endRecords, fileHeader, headerLength, type ZipEntry } from './internal/zip-records.js';
import type { PngFrame } from './png.js';

export interface PngZipProgress {
    readonly phase: 'writing' | 'finalizing';
    /** Complete PNG entries acknowledged by the destination. */
    readonly framesWritten: number;
    /** All acknowledged ZIP bytes, including headers. */
    readonly bytesWritten: number;
}

export interface PngZipOptions {
    /** ASCII letters, digits and underscores, 1..48 characters. Default: frame. */
    readonly prefix?: string;
    /** Fixed decimal width, 1..16. Default: 6. Overflow rejects. */
    readonly digits?: number;
    /** Exact count. Detects a truncated source before closing the archive. */
    readonly expectedFrames?: number;
    /** Inclusive hard limits, independent of expectedFrames. */
    readonly maxFrames?: number;
    readonly maxOutputBytes?: number;
    /** Append timeline.json with dimensions, names and timing. Default: false. */
    readonly includeTimeline?: boolean;
    /** Also pass this signal to createPngSequence to interrupt pending renders. */
    readonly signal?: AbortSignal;
    /** Synchronous observer. Exceptions are ignored. */
    readonly onProgress?: (progress: PngZipProgress) => void;
}

export interface PngZipResult {
    readonly mimeType: 'application/zip';
    readonly framesWritten: number;
    readonly bytesWritten: number;
    readonly durationUs: number;
    readonly zip64: boolean;
}

const blockSize = 64 * 1024;
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const manifest = 'timeline.json';
type Bytes = Uint8Array<ArrayBuffer>;

function positive(value: number, label: string) {
    if (typeof value !== 'number') throw new TypeError(label + ' must be a number');
    if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError('Invalid ' + label);
}

function settings(options: PngZipOptions) {
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new TypeError('Expected ZIP options');
    const { prefix = 'frame', digits = 6, includeTimeline = false, expectedFrames, maxFrames,
        maxOutputBytes = Number.MAX_SAFE_INTEGER, signal, onProgress } = options;
    if (typeof prefix !== 'string' || typeof includeTimeline !== 'boolean' ||
        (onProgress !== undefined && typeof onProgress !== 'function') ||
        (signal !== undefined && !(signal instanceof AbortSignal))) throw new TypeError('Invalid ZIP options');
    if (!/^[A-Za-z0-9_]{1,48}$/.test(prefix)) throw new RangeError('Invalid ZIP name prefix');
    positive(digits, 'digits');
    if (digits > 16) throw new RangeError('Too many ZIP filename digits');
    positive(maxOutputBytes, 'maxOutputBytes');
    if (maxFrames !== undefined) positive(maxFrames, 'maxFrames');
    const capacity = Math.min(maxFrames ?? Number.MAX_SAFE_INTEGER, 10 ** digits);
    if (expectedFrames !== undefined) {
        positive(expectedFrames, 'expectedFrames');
        if (expectedFrames > capacity) throw new RangeError('expectedFrames exceeds ZIP capacity');
    }
    const filename = (index: number) => prefix + '-' + String(index).padStart(digits, '0') + '.png';
    return { filename, includeTimeline, expectedFrames, limit: expectedFrames ?? capacity, maxOutputBytes, signal, onProgress };
}

async function* pngChunks(blob: Blob, size: number, check: () => void) {
    for (let start = 0; start < size; start += blockSize) {
        check();
        const end = Math.min(start + blockSize, size);
        const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
        check();
        if (bytes.length !== end - start || (!start && signature.some((byte, i) => byte !== bytes[i]))) {
            throw new DOMException('Invalid PNG data', 'DataError');
        }
        yield bytes;
    }
}

function updateCrc(crc: number, bytes: Bytes) {
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 255] ^ (crc >>> 8);
    return crc;
}

// Names and numbers are ASCII. Encoded byte counts equal string lengths.
function timelineStart(width: number, height: number, durationUs: number) {
    return '{"version":1,"width":' + width + ',"height":' + height + ',"durationUs":' + durationUs + ',"frames":[';
}
function timelineRow(index: number, name: string, timestampUs: number, durationUs: number) {
    return (index ? ',' : '') + JSON.stringify({ index, name, timestampUs, durationUs });
}
function* timelineChunks(start: string, durations: number[], filename: (index: number) => string) {
    const encoder = new TextEncoder();
    let text = start, timestamp = 0;
    for (let i = 0; i < durations.length; i++) {
        const row = timelineRow(i, filename(i), timestamp, durations[i]);
        if (text.length + row.length + 2 > blockSize) {
            yield encoder.encode(text);
            text = '';
        }
        text += row;
        timestamp += durations[i];
    }
    yield encoder.encode(text + ']}');
}

/**
 * Takes exclusive ownership of an empty, open output stream once locked.
 * Resolves after close. Aborts on failure before close. Never buffers a full ZIP.
 */
export async function writePngZip(
    frames: AsyncIterable<PngFrame>,
    destination: WritableStream<Uint8Array<ArrayBuffer>>,
    options: PngZipOptions = {},
): Promise<PngZipResult> {
    const writer = destination.getWriter();
    let iterator: AsyncIterator<PngFrame> | undefined;
    let closing = false;
    try {
        const { filename, includeTimeline, expectedFrames, limit, maxOutputBytes, signal, onProgress } = settings(options);
        const entries: ZipEntry[] = [];
        const durations: number[] | undefined = includeTimeline ? [] : undefined;
        let width = 0, height = 0, durationUs = 0, rowBytes = 0;
        let bytesWritten = 0, directoryBytes = 0, manifestBytes = 0;
        let lastYield = Date.now();

        function check() {
            if (signal?.aborted) throw new DOMException('PNG ZIP export aborted', 'AbortError');
        }
        // A fast in-memory stream can otherwise keep the entire job on the microtask queue.
        async function checkpoint() {
            check();
            if (Date.now() - lastYield >= 32) {
                await new Promise(resolve => setTimeout(resolve, 0));
                lastYield = Date.now();
                check();
            }
        }
        function budget(total: number) {
            if (!Number.isSafeInteger(total) || total > maxOutputBytes) throw new RangeError('ZIP output limit exceeded');
        }
        function progress(phase: PngZipProgress['phase']) {
            check();
            try { onProgress?.(Object.freeze({ phase, framesWritten: entries.length, bytesWritten })); }
            catch { /* Observers cannot fail an export. */ }
            check();
        }
        async function write(bytes: Bytes) {
            check();
            const end = bytesWritten + bytes.length;
            budget(end);
            await writer.write(bytes);
            bytesWritten = end;
            check();
        }
        async function store(name: string, size: number, chunks: () => AsyncIterable<Bytes> | Iterable<Bytes>) {
            let crc = 0xffffffff;
            for await (const bytes of chunks()) {
                crc = updateCrc(crc, bytes);
                await checkpoint();
            }
            const entry = { offset: bytesWritten, size, crc: (crc ^ 0xffffffff) >>> 0 };
            await write(fileHeader(name, entry, false));
            for await (const bytes of chunks()) {
                await write(bytes);
                await checkpoint();
            }
            entries.push(entry);
            directoryBytes += headerLength(name, size, entry.offset, true);
        }
        async function add(frame: PngFrame) {
            const { index, timestampUs, durationUs: delay, width: w, height: h, blob } = frame;
            if (typeof index !== 'number' || typeof timestampUs !== 'number' || !(blob instanceof Blob)) {
                throw new TypeError('Expected a PNG frame');
            }
            positive(w, 'width');
            positive(h, 'height');
            positive(delay, 'durationUs');
            if (index !== entries.length || index >= limit || timestampUs !== durationUs ||
                !Number.isSafeInteger(durationUs + delay) || (index && (w !== width || h !== height))) {
                throw new RangeError('Invalid PNG order, count, timing or dimensions');
            }
            const size = blob.size;
            if (blob.type !== 'image/png' || size < signature.length) throw new DOMException('Expected PNG data', 'DataError');
            positive(size, 'PNG size');
            width = w;
            height = h;
            durationUs += delay;
            const name = filename(index);

            // Reserve the entire tail of a valid archive before writing this frame.
            let offset = bytesWritten + headerLength(name, size, bytesWritten, false) + size;
            let central = directoryBytes + headerLength(name, size, bytesWritten, true);
            if (durations) {
                durations.push(delay);
                rowBytes += timelineRow(index, name, timestampUs, delay).length;
                manifestBytes = timelineStart(width, height, durationUs).length + rowBytes + 2;
                central += headerLength(manifest, manifestBytes, offset, true);
                offset += headerLength(manifest, manifestBytes, offset, false) + manifestBytes;
            }
            budget(directoryPlan(index + 1 + Number(includeTimeline), offset, central).total);
            await store(name, size, () => pngChunks(blob, size, check));
            progress('writing');
        }

        // Keep the iterator result in a per-frame async scope. A suspended loop
        // can otherwise keep the previous Blob alive while awaiting next().
        async function pull(source: AsyncIterator<PngFrame>): Promise<boolean> {
            check();
            const step = await source.next();
            if (!step || typeof step !== 'object') throw new TypeError('Invalid PNG iterator result');
            if (step.done) return false;
            check();
            await add(step.value);
            return true;
        }
        check();
        iterator = frames[Symbol.asyncIterator]();
        while (await pull(iterator)) { /* One complete PNG per pull. */ }
        iterator = undefined;
        check();
        const framesWritten = entries.length;
        if (!framesWritten || (expectedFrames !== undefined && expectedFrames !== framesWritten)) {
            throw new RangeError('Unexpected PNG frame count');
        }
        progress('finalizing');
        if (durations) {
            const start = timelineStart(width, height, durationUs);
            await store(manifest, manifestBytes, () => timelineChunks(start, durations, filename));
        }
        const plan = directoryPlan(entries.length, bytesWritten, directoryBytes);
        // Batch small directory records without handing the sink a reusable buffer.
        let block = new Uint8Array(Math.min(blockSize, directoryBytes)), used = 0;
        for (let i = 0; i < entries.length; i++) {
            const header = fileHeader(i < framesWritten ? filename(i) : manifest, entries[i], true);
            if (used + header.length > block.length) {
                await write(block.subarray(0, used));
                await checkpoint();
                block = new Uint8Array(blockSize);
                used = 0;
            }
            block.set(header, used);
            used += header.length;
        }
        await write(block.subarray(0, used));
        await write(endRecords(plan));
        if (bytesWritten !== plan.total) throw new Error('ZIP length mismatch');
        check();
        closing = true;
        await writer.close();
        return { mimeType: 'application/zip', framesWritten, bytesWritten, durationUs, zip64: plan.zip64 };
    } catch (error) {
        if (!closing) {
            await Promise.allSettled([
                Promise.resolve().then(() => iterator?.return?.()),
                Promise.resolve().then(() => writer.abort(error)),
            ]);
        }
        throw error;
    } finally {
        writer.releaseLock();
    }
}
