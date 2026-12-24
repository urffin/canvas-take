import test from 'node:test';
import assert from 'node:assert/strict';
import { createFrameTimeline, renderTimeline } from '@grundyjs/canvas-take/timeline';
import { createPngSequence } from '@grundyjs/canvas-take/png';
import { createGifExporter } from '@grundyjs/canvas-take/gif';
import { createGifencEncoder } from '@grundyjs/canvas-take/gif/gifenc';
import { parseGIF, decompressFrames } from 'gifuct-js';
import { createApngExporter } from '@grundyjs/canvas-take/apng';
import { createWebpExporter } from '@grundyjs/canvas-take/webp';
import { encoder as apngEncoder } from './fixtures/apng-controller.mjs';
import { encoder as webpEncoder } from './fixtures/webp-controller.mjs';

const canvas = {
    width: 1, height: 1,
    getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray([10, 40, 100, 255]) }) }),
    convertToBlob: async () => new Blob(['frame'], { type: 'image/png' }),
};
const scene = { fps: 30, frameCount: 60, render: () => canvas };

test('timeline is lazy, replayable, and contiguous with fractional fps', () => {
    const settings = { fps: 24000 / 1001, frameCount: 24000 };
    const t = createFrameTimeline(settings);
    settings.fps = 30;
    assert.ok(Object.isFrozen(t));
    let end = 0;
    for (const frame of t) {
        assert.equal(frame.timestampUs, end);
        assert.ok(frame.durationUs === 41708 || frame.durationUs === 41709);
        end += frame.durationUs;
    }
    assert.equal(end, t.durationUs);
    assert.equal(end, 1001000000);
    assert.deepEqual(t[Symbol.iterator]().next().value, t.at(0));
    for (const i of [-1, 0.1, 24000, NaN]) assert.throws(() => t.at(i), RangeError);
    const huge = createFrameTimeline({ frameCount: 4_000_000_000, fps: 1e6 });
    assert.equal(huge.at(huge.frameCount - 1).timestampUs, 3999999999);
});

test('one renderer drives PNG, MP4, WebM, GIF, APNG and WebP sequentially', async () => {
    const expected = [...createFrameTimeline(scene)];
    const draws = [];
    let writing = false;
    const source = { ...scene, async render(time) {
        assert.equal(writing, false);
        draws.push({ ...time });
        time.index = -1;
        return canvas;
    }};
    for await (const frame of createPngSequence(source)) {
        const { blob, width, height, ...time } = frame;
        assert.deepEqual(time, expected[time.index]);
    }
    assert.deepEqual(draws, expected);
    for (const format of ['mp4', 'webm', 'gif', 'apng', 'webp']) {
        draws.length = 0;
        const received = [];
        await renderTimeline(source, { format, exporter: { async addFrame(bitmap, timing) {
            assert.equal(bitmap, canvas);
            writing = true;
            await Promise.resolve();
            received.push(timing);
            writing = false;
        } } });
        assert.deepEqual(draws, expected);
        if (format === 'mp4' || format === 'webm') assert.deepEqual(received, expected);
        else {
            assert.deepEqual(received.slice(0, 3), format === 'gif' ? [30, 40, 30] : [33, 34, 33]);
            assert.equal(received.reduce((a, b) => a + b), 2000);
        }
    }
});

test('the real GIF exporter encodes exactly two seconds at 30 fps', async () => {
    const exporter = createGifExporter({ encoder: createGifencEncoder() });
    try {
        await renderTimeline(scene, { format: 'gif', exporter });
        const frames = decompressFrames(parseGIF(await (await exporter.finish()).arrayBuffer()), true);
        assert.equal(frames.length, 60);
        assert.equal(frames.reduce((sum, f) => sum + f.delay, 0), 2000);
    } finally { exporter.dispose(); }
});

test('APNG and WebP controllers accept the same fractional timeline with custom encoders', async () => {
    for (const [format, create, makeEncoder] of [
        ['apng', createApngExporter, apngEncoder], ['webp', createWebpExporter, webpEncoder],
    ]) {
        const { factory, stats } = makeEncoder();
        const exporter = create({ encoder: factory });
        try {
            await renderTimeline({ ...scene, frameCount: 24, fps: 24000 / 1001 }, { format, exporter });
            assert.equal(stats.frames.reduce((sum, f) => sum + f.durationMs, 0), 1001);
            assert.equal((await exporter.finish()).type, 'image/' + format);
        } finally { exporter.dispose(); }
    }
});

test('image timing uses the original rate at half ticks and rejects unrepresentable rates before drawing', async () => {
    let calls = 0;
    const source = { ...scene, render() { calls++; return canvas; } };
    const delays = [];
    const exporter = { async addFrame(_, delay) { delays.push(delay); } };
    for (const [format, fps] of [['gif', 101], ['gif', 0.001], ['apng', 1001], ['apng', 0.01],
        ['webp', 1001], ['webp', 0.00001], ['mp4', Infinity]]) {
        await assert.rejects(renderTimeline({ ...source, fps }, { format, exporter }), RangeError);
    }
    await assert.rejects(renderTimeline(source, { format: 'other', exporter }), TypeError);
    assert.equal(calls, 0);
    await renderTimeline({ ...source, frameCount: 2, fps: 1000 / 14.9999 }, { format: 'gif', exporter });
    assert.deepEqual(delays, [10, 20]);
});

test('aborted or failed timelines leave the exporter lifecycle to the caller', async () => {
    for (const when of ['before', 'render', 'addFrame', 'error']) {
        const controller = new AbortController();
        let draws = 0, writes = 0;
        if (when === 'before') controller.abort();
        const source = { ...scene, signal: controller.signal, async render() {
            draws++;
            if (when === 'render') controller.abort();
            return canvas;
        }};
        const exporter = { async addFrame() {
            writes++;
            if (when === 'error') throw new Error('sink failed');
            controller.abort();
        }, finish: assert.fail, dispose: assert.fail };
        await assert.rejects(renderTimeline(source, { format: 'webm', exporter }),
            when === 'error' ? /sink failed/ : { name: 'AbortError' });
        assert.equal(draws, when === 'before' ? 0 : 1);
        assert.equal(writes, ['error', 'addFrame'].includes(when) ? 1 : 0);
    }
});
