import { createGifExporter } from '/dist/gif.js';
import { createGifencEncoder } from '/dist/gifenc.js';
import { createGifWorkerEncoder } from '/dist/gif-worker.js';
import { collectGifPaletteSample, yieldGifPaletteTask } from '../dist/internal/gif-palette-sampling.js';
import { buildSampledGifPalette } from '../dist/internal/gif-sampled-palette.js';
import { createBenchmarkEncoder, createExactAccentMapper } from '../scripts/lib/gif-palette-codec.mjs';
import { makePaletteFrame } from './gif-palette-scenes.mjs';

const preparePalette = Symbol.for('@grundyjs/canvas-take/gif/sampled-palette-preparation/v1');
const rawPreparation = Symbol.for('@grundyjs/canvas-take/gif/raw-preparation/v1');
const retained = [];
let result;

function assert(value, message) {
    if (!value) throw new Error(message);
}

function observePreparation(factory, stats) {
    return settings => {
        const encoder = factory(settings);
        return {
            addFrame: encoder.addFrame.bind(encoder),
            finish: encoder.finish.bind(encoder),
            dispose: encoder.dispose.bind(encoder),
            [rawPreparation]: encoder[rawPreparation]?.bind(encoder),
            async [preparePalette](...args) {
                const start = performance.now();
                try { await encoder[preparePalette](...args); }
                finally { stats.preparationMs = performance.now() - start; }
            }
        };
    };
}

function referenceEncoder(maxColors, accents, source) {
    return ({ repeat }) => {
        let encoder;
        const abort = new AbortController();
        return {
            async [preparePalette](width, height, background) {
                const sample = await collectGifPaletteSample(source, width, height, abort.signal, background);
                await yieldGifPaletteTask(abort.signal);
                const palette = buildSampledGifPalette(sample, maxColors, accents, 'rgb565');
                encoder = createBenchmarkEncoder(maxColors, palette, createExactAccentMapper(palette, accents))({ repeat });
                await yieldGifPaletteTask(abort.signal);
            },
            addFrame: frame => encoder.addFrame(frame),
            finish: () => encoder.finish(),
            dispose() { encoder?.dispose(); encoder = undefined; abort.abort(); }
        };
    };
}

function installResourceProbe(stats, refs) {
    const NativeWorker = window.Worker;
    const NativePixels = window.Uint8ClampedArray;
    window.Worker = class extends NativeWorker {
        constructor(...args) {
            super(...args);
            stats.workersCreated++;
        }
        postMessage(message, transfer) {
            const buffer = transfer[0];
            const bytes = buffer?.byteLength;
            super.postMessage(message, transfer);
            if (buffer) {
                refs.transferred.push(new WeakRef(buffer));
                stats.transfers++;
                if (buffer.detached) stats.detached++;
                if (message.action === 'palette-sample-v1') stats.sampleTransfers.push(bytes);
                else stats.frameActions[message.action] = (stats.frameActions[message.action] ?? 0) + 1;
            }
        }
        terminate() {
            stats.workersTerminated++;
            super.terminate();
        }
    };
    window.Uint8ClampedArray = new Proxy(NativePixels, {
        construct(target, args) {
            const data = Reflect.construct(target, args);
            if (args[0] === 65536 && args.length === 1) {
                stats.sampleAllocations.push(data.byteLength);
                refs.samples.push(new WeakRef(data));
            }
            return data;
        }
    });
    return () => {
        window.Worker = NativeWorker;
        window.Uint8ClampedArray = NativePixels;
    };
}

async function run({ scene, width, height, count, mode, maxColors, accents, profile = false, cancel = false, retain = false }) {
    const stats = { preparationMs: null, replayPaintMs: 0, livePaintMs: 0, sampleReads: [],
        sampleTransfers: [], sampleAllocations: [], workersCreated: 0, workersTerminated: 0,
        transfers: 0, detached: 0, frameActions: {} };
    const refs = { samples: [], replayReadbacks: [], liveReadbacks: [], transferred: [], outputBlobs: [] };
    const restore = profile ? installResourceProbe(stats, refs) : () => {};
    const abort = new AbortController();
    const reason = new DOMException('benchmark cancellation', 'AbortError');
    const progress = [];
    const samplePath = mode !== 'per-frame-sync' && mode !== 'per-frame-worker';
    const workerPath = mode === 'sampled-worker' || mode === 'per-frame-worker';
    let exporter, sampleReadStarted, abortAt, abortTiming, timer, lateTimer, lateRead;
    result = undefined;

    function makeCanvas(readbacks) {
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (profile) {
            const read = ctx.getImageData.bind(ctx);
            ctx.getImageData = (...args) => {
                const image = read(...args);
                readbacks.push(new WeakRef(image.data));
                return image;
            };
        }
        return { canvas, ctx };
    }
    function paint(index, target, metric) {
        const start = performance.now();
        const frame = makePaletteFrame(scene === 'same-blue' ? 'scene-cut' : scene, width, height, count, index);
        if (scene === 'same-blue') {
            for (let offset = 2; offset < frame.data.length; offset += 4) frame.data[offset] = accents[0][2];
        }
        target.ctx.putImageData(new ImageData(frame.data, width, height), 0, 0);
        stats[metric] += performance.now() - start;
        return frame.durationMs;
    }

    try {
        const live = makeCanvas(refs.liveReadbacks);
        const replay = samplePath && makeCanvas(refs.replayReadbacks);
        const source = { frameCount: count, readFrame(index) {
            stats.sampleReads.push(index);
            if (cancel) {
                sampleReadStarted = performance.now();
                return new Promise(resolve => {
                    timer = setTimeout(() => {
                        abortAt = performance.now();
                        abort.abort(reason);
                        lateRead = new Promise(done => {
                            lateTimer = setTimeout(() => { resolve(replay.canvas); done(); }, 0);
                        });
                    }, 5);
                });
            }
            paint(index, replay, 'replayPaintMs');
            return replay.canvas;
        } };
        const settings = { maxColors, workerUrl: '/dist/gif-worker-runtime.js' };
        const descriptor = { mode: 'sampled', accentColors: accents, source };
        const factories = {
            'per-frame-sync': () => createGifencEncoder(settings),
            'per-frame-worker': () => createGifWorkerEncoder(settings),
            'sampled-sync': () => createGifencEncoder({ ...settings, palette: descriptor }),
            'sampled-worker': () => createGifWorkerEncoder({ ...settings, palette: descriptor }),
            reference: () => referenceEncoder(maxColors, accents, source)
        };
        const started = performance.now();
        const factory = factories[mode]();
        exporter = createGifExporter({ encoder: samplePath ? observePreparation(factory, stats) : factory,
            signal: abort.signal, onProgress: cancel ? value => progress.push(value.phase) : undefined });
        let blob;
        try {
            for (let index = 0; index < count; index++) {
                const durationMs = paint(index, live, 'livePaintMs');
                await exporter.addFrame(live.canvas, durationMs);
            }
            blob = await exporter.finish();
        } catch (error) {
            if (!cancel || error !== reason) throw error;
            const settledAt = performance.now();
            abortTiming = { readToAbortMs: abortAt - sampleReadStarted, afterAbortMs: settledAt - abortAt,
                afterDeadlineMs: settledAt - sampleReadStarted - 5 };
        }
        const totalMs = performance.now() - started;
        if (cancel) {
            await lateRead;
            assert(!blob && abortTiming && exporter.state === 'aborted' && progress.join() === 'aborted',
                'Cancellation changed state, reason, Blob or progress after the late read');
        } else {
            assert(blob?.type === 'image/gif' && exporter.state === 'finished', 'GIF export failed');
            assert(stats.sampleReads.length === (samplePath ? 4 : 0), 'Unexpected sample replay count');
        }
        if (profile && workerPath) {
            assert(stats.workersCreated === 1 && stats.workersTerminated === 1 && stats.transfers === stats.detached,
                'Worker termination or transferred-buffer detachment failed');
        }
        if (retain) {
            if (blob) refs.outputBlobs.push(new WeakRef(blob));
            retained.push({ exporter, refs });
        }
        // Publish bytes only for the driver. Dropping them leaves the terminal exporter held for the GC check.
        result = blob;
        return { totalMs, encodeMs: totalMs - stats.livePaintMs, size: blob?.size, stats,
            abort: abortTiming, terminal: exporter.state };
    } finally {
        clearTimeout(timer);
        clearTimeout(lateTimer);
        if (!retain) exporter?.dispose();
        restore();
    }
}

window.sampledBenchmark = {
    run,
    async output() {
        const blob = result;
        result = undefined;
        if (!blob) return null;
        const bytes = await blob.arrayBuffer();
        const sha256 = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
            .map(byte => byte.toString(16).padStart(2, '0')).join('');
        return { sha256, size: bytes.byteLength };
    },
    discardOutput() { result = undefined; },
    references() {
        return retained.map(({ exporter, refs }) => ({
            state: exporter.state,
            ...Object.fromEntries(Object.entries(refs).map(([key, values]) => [
                key, { created: values.length, live: values.filter(ref => ref.deref() !== undefined).length }
            ]))
        }));
    },
    release() {
        for (const { exporter } of retained) exporter.dispose();
        retained.length = 0;
        result = undefined;
    }
};
