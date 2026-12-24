import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { setImmediate } from 'node:timers/promises';
import { writePngZip } from '@grundyjs/canvas-take/zip';
import { createPngSequence } from '@grundyjs/canvas-take/png';
import { fileHeader, headerLength, directoryPlan, endRecords } from '../dist/internal/zip-records.js';
import { frame, png, source } from './fixtures/png-zip.mjs';
import { unpack } from './fixtures/read-zip.mjs';

function sink() {
    const chunks = [];
    const state = { chunks, aborted: [], closed: 0 };
    state.output = new WritableStream({
        write(data) { chunks.push(data); },
        abort(reason) { state.aborted.push(reason); },
        close() { state.closed++; },
    });
    return state;
}
async function archive(input, options) {
    const dest = sink();
    const result = await writePngZip(input, dest.output, options);
    const bytes = Buffer.concat(dest.chunks);
    assert.equal(dest.closed, 1);
    assert.equal(dest.aborted.length, 0);
    assert.equal(dest.output.locked, false);
    assert.equal(result.bytesWritten, bytes.length);
    assert.ok(dest.chunks.every(c => c.length > 0 && c.length <= 65536));
    return { result, bytes, files: unpack(bytes) };
}
async function* list(...frames) { yield* frames; }

test('ZIP preserves exact PNG bytes, variable timing and immutable progress', async () => {
    const blobs = [png(), png(12, 150000)];
    const events = [];
    const input = list(frame(0, blobs[0]), { ...frame(1, blobs[1]), durationUs: 45678 });
    const options = { digits: 2, prefix: 'Shot_2', expectedFrames: 2, maxFrames: 2, includeTimeline: true,
        onProgress(event) { events.push(event); throw new Error('observer'); } };
    const pending = archive(input, options);
    options.prefix = 'mutated';
    const { result, files } = await pending;
    assert.deepEqual([...files.keys()], ['Shot_2-00.png', 'Shot_2-01.png', 'timeline.json']);
    for (const [i, blob] of blobs.entries()) {
        assert.deepEqual(files.get('Shot_2-0' + i + '.png'), Buffer.from(await blob.arrayBuffer()));
    }
    assert.deepEqual(JSON.parse(files.get('timeline.json')), {
        version: 1, width: 1, height: 1, durationUs: 46678,
        frames: [{ index: 0, name: 'Shot_2-00.png', timestampUs: 0, durationUs: 1000 },
            { index: 1, name: 'Shot_2-01.png', timestampUs: 1000, durationUs: 45678 }],
    });
    assert.equal(result.mimeType, 'application/zip');
    assert.equal(result.durationUs, 46678);
    assert.equal(result.framesWritten, 2);
    assert.equal(result.zip64, false);
    assert.ok(events.every(Object.isFrozen));
    assert.deepEqual(events.map(p => [p.phase, p.framesWritten]), [['writing', 1], ['writing', 2], ['finalizing', 2]]);
    assert.equal(events[0].bytesWritten, 30 + 'Shot_2-00.png'.length + blobs[0].size);
    assert.equal(events[2].bytesWritten, events[1].bytesWritten);
    assert.ok(events[2].bytesWritten < result.bytesWritten);
});

test('ZIP default is a single numbered file without metadata, with deterministic output', async () => {
    const a = await archive(source(1));
    const b = await archive(source(1));
    assert.deepEqual([...a.files.keys()], ['frame-000000.png']);
    assert.deepEqual(a.bytes, b.bytes);
});

test('large manifest and directory cross chunk boundaries without losing names or timing', async () => {
    const { files } = await archive(source(1200), { includeTimeline: true });
    const timeline = JSON.parse(files.get('timeline.json'));
    assert.equal(files.size, 1201);
    assert.equal(timeline.frames.length, 1200);
    assert.equal(timeline.durationUs, 1200000);
    assert.equal(timeline.frames.at(-1).name, 'frame-001199.png');
});

test('ZIP checks the complete output budget before each PNG, including the manifest and directory', async () => {
    for (const includeTimeline of [false, true]) {
        const { bytes } = await archive(source(2), { includeTimeline });
        const exact = await archive(source(2), { includeTimeline, maxOutputBytes: bytes.length });
        assert.deepEqual(bytes, exact.bytes);
        const dest = sink();
        await assert.rejects(writePngZip(source(2), dest.output, { includeTimeline, maxOutputBytes: bytes.length - 1 }), RangeError);
        assert.equal(dest.chunks.length, 2); // first local header and first image only
        assert.equal(dest.aborted.length, 1);
        assert.equal(dest.closed, 0);
        const empty = sink();
        await assert.rejects(writePngZip(source(1), empty.output, { maxOutputBytes: 1 }), RangeError);
        assert.equal(empty.chunks.length, 0);
    }
});

test('invalid options abort an acquired output without acquiring the iterator', async () => {
    let calls = 0;
    const input = { [Symbol.asyncIterator]() { calls++; return source(2); } };
    for (const options of [{ digits: 0 }, { digits: 17 }, { digits: 1, expectedFrames: 11 },
        { maxFrames: 2, expectedFrames: 3 }, { expectedFrames: 0 }, { maxFrames: 2.5 }, { maxOutputBytes: Infinity },
        ...['', 'a/b', '..', 'x\\y', 'x\n', 'x'.repeat(49)].map(prefix => ({ prefix }))]) {
        const dest = sink();
        await assert.rejects(writePngZip(input, dest.output, options), RangeError);
        assert.equal(dest.output.locked, false);
        assert.equal(dest.aborted.length, 1);
    }
    for (const options of [null, { includeTimeline: 1 }, { prefix: 10 }, { digits: '3' }, { signal: {} }, { onProgress: true }]) {
        await assert.rejects(writePngZip(input, sink().output, options), TypeError);
    }
    const dest = sink();
    const writer = dest.output.getWriter();
    await assert.rejects(writePngZip(input, dest.output), TypeError);
    assert.equal(dest.aborted.length, 0);
    assert.equal(calls, 0);
    await writer.close();
    writer.releaseLock();
});

test('invalid frame shape, signature, dimensions, timing, name and count never finalize', async () => {
    for (const [input, options, error] of [
        [source(0), {}, RangeError], [source(11), { digits: 1 }, RangeError],
        [source(1), { expectedFrames: 2 }, RangeError], [source(2), { expectedFrames: 1 }, RangeError],
        [source(2), { maxFrames: 1 }, RangeError], [list({}), {}, TypeError],
        [list(frame(1)), {}, RangeError], [list({ ...frame(), height: 0 }), {}, RangeError],
        [list(frame(), { ...frame(1), width: 2 }), {}, RangeError],
        [list(frame(), { ...frame(1), timestampUs: 999 }), {}, RangeError],
        [list(frame(), { ...frame(1), durationUs: Number.MAX_SAFE_INTEGER }), {}, RangeError],
        [list(frame(0, new Blob([]))), {}, { name: 'DataError' }],
        [list(frame(0, new Blob(['not a PNG'], { type: 'image/png' }))), {}, { name: 'DataError' }],
        [list(frame(0, new Blob([png()], { type: 'image/webp' }))), {}, { name: 'DataError' }],
    ]) {
        const dest = sink();
        await assert.rejects(writePngZip(input, dest.output, options), error);
        assert.equal(dest.closed, 0);
        assert.equal(dest.aborted.length, 1);
        assert.equal(dest.output.locked, false);
    }
});

test('a pending write blocks further rendering and concurrent writes', async () => {
    const gate = Promise.withResolvers(), entered = Promise.withResolvers();
    let renders = 0, writes = 0;
    const input = createPngSequence({ fps: 30, frameCount: 2, render() {
        renders++;
        return { width: 1, height: 1, getContext() {}, async convertToBlob() { return png(); } };
    } });
    const pending = writePngZip(input, new WritableStream({
        async write() { if (++writes === 2) { entered.resolve(); await gate.promise; } },
    }));
    await entered.promise;
    await setImmediate();
    assert.equal(renders, 1);
    assert.equal(writes, 2);
    gate.resolve();
    assert.equal((await pending).framesWritten, 2);
    assert.equal(renders, 2);
});

test('abort before start, during pull, CRC, output, progress, finalization and close', async () => {
    for (const stage of ['start', 'pull', 'crc', 'write', 'writing', 'finalizing', 'directory', 'close']) {
        const controller = new AbortController();
        let pulls = 0, returns = 0, writes = 0, aborts = 0, closes = 0;
        const cancel = phase => { if (stage === phase) controller.abort(); };
        const blob = png();
        const slice = blob.slice.bind(blob);
        blob.slice = (...args) => { cancel('crc'); return slice(...args); };
        const input = {
            [Symbol.asyncIterator]() { return this; },
            async next() {
                cancel('pull');
                return pulls++ ? { done: true } : { value: frame(0, blob) };
            },
            async return() { returns++; return { done: true }; },
        };
        const out = new WritableStream({
            write() { cancel(++writes === 3 ? 'directory' : 'write'); },
            close() { closes++; cancel('close'); },
            abort() { aborts++; },
        });
        cancel('start');
        const pending = writePngZip(input, out, { signal: controller.signal, onProgress: p => cancel(p.phase) });
        if (stage === 'close') assert.equal((await pending).framesWritten, 1);
        else await assert.rejects(pending, { name: 'AbortError' });
        assert.ok(controller.signal.aborted);
        assert.equal(out.locked, false);
        assert.equal(returns, pulls === 1 ? 1 : 0);
        assert.equal(closes, stage === 'close' ? 1 : 0);
        assert.equal(aborts, 1 - closes);
        if (['start', 'pull', 'crc'].includes(stage)) assert.equal(writes, 0);
        if (stage === 'write') assert.equal(writes, 1);
        if (stage === 'directory') assert.equal(writes, 3);
    }
});

test('preserve the first failure and await cleanup even when cleanup fails', async () => {
    for (const stage of ['source', 'write', 'close']) {
        const failure = new Error(stage);
        let returns = 0, aborts = 0, closes = 0, reads = 0;
        const input = {
            [Symbol.asyncIterator]() { return this; },
            async next() {
                if (stage === 'source') throw failure;
                return reads++ ? { done: true } : { value: frame() };
            },
            async return() { await setImmediate(); returns++; throw new Error('return failed'); },
        };
        const out = new WritableStream({
            write() { if (stage === 'write') throw failure; },
            async abort() { await setImmediate(); aborts++; throw new Error('abort failed'); },
            close() { closes++; throw failure; },
        });
        await assert.rejects(writePngZip(input, out), error => error === failure);
        assert.equal(out.locked, false);
        assert.equal(returns, stage === 'close' ? 0 : 1);
        assert.equal(aborts, stage === 'source' ? 1 : 0);
        assert.equal(closes, stage === 'close' ? 1 : 0);
    }
});

test('ZIP64 header fields, directory size, offset, count and safe integer boundaries', () => {
    const max = 0xffffffff;
    for (const size of [max - 1, max, max + 1]) for (const offset of [max - 1, max, max + 1]) {
        for (const central of [false, true]) {
            const b = Buffer.from(fileHeader('x', { offset, size, crc: 7 }, central));
            assert.equal(b.length, headerLength('x', size, offset, central));
            const extra = central ? 47 : 31;
            assert.equal(b.readUInt32LE(central ? 20 : 18), Math.min(max, size));
            if (central) assert.equal(b.readUInt32LE(42), Math.min(max, offset));
            const fields = [...(size >= max ? [size, size] : []), ...(central && offset >= max ? [offset] : [])];
            if (fields.length) {
                assert.equal(b.readUInt16LE(extra), 1);
                assert.equal(b.readUInt16LE(extra + 2), fields.length * 8);
                fields.forEach((value, i) => assert.equal(b.readBigUInt64LE(extra + 4 + i * 8), BigInt(value)));
            } else assert.equal(b.length, extra);
        }
    }
    assert.equal(directoryPlan(65534, max - 1, 25).zip64, false);
    for (const [count, offset, size] of [[65535, 100, 50], [65536, 100, 20], [1, max, 50], [1, 12, max + 1]]) {
        const plan = directoryPlan(count, offset, size);
        assert.equal(plan.zip64, true);
        const b = Buffer.from(endRecords(plan));
        assert.equal(b.length, 98);
        assert.equal(b.readUInt32LE(0), 0x06064b50);
        assert.equal(b.readBigUInt64LE(32), BigInt(count));
        assert.equal(b.readBigUInt64LE(40), BigInt(size));
        assert.equal(b.readBigUInt64LE(48), BigInt(offset));
        assert.equal(b.readUInt32LE(56), 0x07064b50);
        assert.equal(b.readBigUInt64LE(64), BigInt(size + offset));
        assert.equal(b.readUInt16LE(86), Math.min(65535, count));
    }
    assert.throws(() => directoryPlan(2, Number.MAX_SAFE_INTEGER, 20), RangeError);
});

test('a discarding stream releases PNG blobs mid-sequence', () => {
    execFileSync(process.execPath, ['--expose-gc', fileURLToPath(new URL('./fixtures/zip-gc.mjs', import.meta.url))],
        { timeout: 60000 });
});
