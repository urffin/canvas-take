import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createPngSequence } from '@grundyjs/canvas-take/png';

const png = () => new Blob(['frame'], { type: 'image/png' });
const surface = (changes = {}) => ({
    width: 3, height: 2, getContext() {},
    toBlob(callback, type) { assert.equal(type, 'image/png'); callback(png()); },
    ...changes,
});
const options = { frameCount: 3, fps: 30, render: () => surface() };
const sequence = changes => createPngSequence({ ...options, ...changes });
const done = { done: true, value: undefined };

test('PNG releases delivered blobs and drops renderers on completion and early close', () => {
    const file = fileURLToPath(new URL('./fixtures/png-gc.mjs', import.meta.url));
    execFileSync(process.execPath, ['--expose-gc', file], { timeout: 30000 });
});

test('PNG pulls one frame at a time and snapshots settings and timing', async () => {
    const seen = [];
    const settings = { ...options, maxFramePixels: 6, render(time) {
        seen.push({ ...time });
        time.index = 99;
        return surface();
    }};
    const frames = createPngSequence(settings);
    assert.equal(frames[Symbol.asyncIterator](), frames);
    Object.assign(settings, { fps: 1, frameCount: 1, maxFramePixels: 2, render: null });
    assert.equal(seen.length, 0);
    for await (const { width, height, blob, ...time } of frames) {
        assert.deepEqual([width, height, blob.type], [3, 2, 'image/png']);
        assert.deepEqual(time, seen.at(-1));
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(seen.length, time.index + 1);
    }
    assert.deepEqual(seen.map(t => [t.index, t.timestampUs, t.durationUs]),
        [[0, 0, 33333], [1, 33333, 33334], [2, 66667, 33333]]);
    assert.deepEqual(await frames.next(), done);
});

test('PNG rejects bad settings synchronously and never draws', () => {
    for (const bad of [{ fps: 0 }, { fps: NaN }, { fps: Infinity }, { fps: 1e6 + 1 }, { fps: 1e-14 },
        { frameCount: 0 }, { frameCount: 1.1 }, { frameCount: 1e10 }, { maxFramePixels: 0 }, { maxFramePixels: 1.5 }]) {
        assert.throws(() => sequence(bad), RangeError);
    }
    for (const bad of [{ render: null }, { signal: {} }, { signal: null }]) assert.throws(() => sequence(bad), TypeError);
});

test('PNG validates dimensions before encoding and closes on failure', async () => {
    for (const bad of [{ width: 0 }, { height: 2.5 }, { width: 4 }, { width: 2, height: 3 }]) {
        let calls = 0;
        const canvas = surface({ toBlob(cb) { calls++; cb(png()); } });
        const frames = sequence({ render: () => canvas, maxFramePixels: 6 });
        await frames.next();
        Object.assign(canvas, bad);
        await assert.rejects(frames.next(), RangeError);
        assert.equal(calls, 1);
        assert.deepEqual(await frames.next(), done);
    }
});

test('PNG preserves renderer and native failures, detects missing or invalid output', async () => {
    const error = new DOMException('tainted', 'SecurityError');
    for (const [render, expected] of [
        [() => null, TypeError], [() => ({}), TypeError],
        [() => surface({ toBlob: undefined }), { name: 'NotSupportedError' }],
        [async () => { throw error; }, e => e === error],
        [() => surface({ toBlob() { throw error; } }), e => e === error],
        [() => surface({ async convertToBlob() { throw error; } }), e => e === error],
        ...[null, new Blob([], { type: 'image/png' }), new Blob(['wrong'])].map(output =>
            [() => surface({ toBlob(cb) { cb(output); } }), { name: 'EncodingError' }]),
    ]) {
        const frames = sequence({ render });
        await assert.rejects(frames.next(), expected);
        assert.deepEqual(await frames.next(), done);
    }
});

test('PNG rejects concurrent and reentrant reads without losing the first image', async () => {
    let reentrant;
    const frames = sequence({ render() {
        reentrant = assert.rejects(frames.next(), { name: 'InvalidStateError' });
        return surface({ async convertToBlob(opts) {
            assert.deepEqual(opts, { type: 'image/png' });
            return png();
        } });
    } });
    const first = frames.next();
    await assert.rejects(frames.next(), { name: 'InvalidStateError' });
    assert.equal((await first).value.index, 0);
    await reentrant;
    assert.equal((await frames.next()).value.index, 1);
    await reentrant;
    await frames.return();
});

test('PNG closes on break, failed save and abort between pulls', async () => {
    for (const mode of ['break', 'throw', 'abort', 'preabort']) {
        const controller = new AbortController();
        let calls = 0;
        const frames = sequence({ signal: controller.signal, render() { calls++; return surface(); } });
        if (mode === 'preabort') controller.abort();
        const consume = async () => {
            for await (const frame of frames) {
                if (mode === 'break') break;
                if (mode === 'throw') throw new Error('save');
                controller.abort('stop');
            }
        };
        if (mode === 'break') await consume();
        else await assert.rejects(consume(), mode === 'throw' ? /save/ : { name: 'AbortError' });
        assert.equal(calls, mode === 'preabort' ? 0 : 1);
        assert.deepEqual(await frames.next(), done);
        assert.deepEqual(await frames.return(), done);
    }
});

for (const stage of ['render', 'encode']) {
    test('PNG cooperative close and abort during ' + stage, async () => {
        for (const abortFirst of [false, true]) {
            const controller = new AbortController();
            const entered = Promise.withResolvers(), blocker = Promise.withResolvers();
            const wait = () => { entered.resolve(); return blocker.promise; };
            let encoded = false;
            const frames = sequence({ signal: controller.signal, async render() {
                if (stage === 'render') await wait();
                return surface({ async convertToBlob() { encoded = true; await wait(); return png(); } });
            } });
            const pull = frames.next();
            await entered.promise;
            if (abortFirst) controller.abort();
            let closed = false;
            const close = frames.return().then(r => { closed = true; return r; });
            controller.abort();
            await Promise.resolve();
            assert.equal(closed, false);
            blocker.resolve();
            if (abortFirst) await assert.rejects(pull, { name: 'AbortError' });
            else assert.deepEqual(await pull, done);
            assert.deepEqual(await close, done);
            assert.equal(encoded, stage === 'encode');
            assert.deepEqual(await frames.next(), done);
        }
    });
}
