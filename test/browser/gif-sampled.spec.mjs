import { expect, test } from '@playwright/test';
import { decompressFrames, parseGIF } from 'gifuct-js';

for (const options of [
    { maxColors: 32, quality: 'high' },
    { maxColors: 64, quality: 'fast', dither: 'bayer-4x4' },
    { maxColors: 32, quality: 'high', mapping: 'stable' },
    { maxColors: 64, quality: 'fast', dither: 'bayer-4x4', mapping: 'stable' }
]) {
    test(`sampled GIF palette uses native Worker routes (${options.quality}, ${options.mapping ?? 'default'})`, async ({ page }) => {
        const workers = [];
        const closed = [];
        const errors = [];
        page.on('worker', worker => {
            workers.push(worker);
            worker.on('close', () => closed.push(worker));
        });
        page.on('pageerror', error => errors.push(error.message));
        await page.goto('/worker-fixture.html', { waitUntil: 'domcontentloaded' });
        const result = await page.evaluate(async options => {
            const { createGifExporter } = await import('/dist/gif.js');
            const { createGifencEncoder } = await import('/dist/gifenc.js');
            const { createGifWorkerEncoder } = await import('/dist/gif-worker.js');

            const NativeWorker = Worker;
            const traces = [];
            let onEntry;
            window.Worker = class extends NativeWorker {
                constructor(...args) {
                    super(...args);
                    this.trace = { actions: [], transfers: [], replies: [], terminated: 0 };
                    traces.push(this.trace);
                    this.addEventListener('message', ({ data }) => {
                        this.trace.replies.push([data.activePalette ?? null, data.rawPreparationVersion ?? null,
                            data.paletteReady ?? null, data.rawFrameEncoded ?? null]);
                        if (data.entered) onEntry?.(data.entered);
                    });
                }
                postMessage(message, transfers) {
                    this.trace.actions.push(message.action);
                    const buffer = transfers[0];
                    const before = buffer?.byteLength;
                    super.postMessage(message, transfers);
                    if (buffer) this.trace.transfers.push([message.action, before, buffer.detached]);
                }
                terminate() {
                    this.trace.terminated++;
                    super.terminate();
                }
            };

            const accent = [242, 245, 249];
            const background = [230, 240, 250];
            const composited = [115, 120, 125];
            function paint(index, canvas) {
                const ctx = canvas.getContext('2d', { willReadFrequently: true });
                ctx.clearRect(0, 0, 96, 72);
                ctx.fillStyle = index === 1 ? '#d28061' : '#293c57';
                ctx.fillRect(0, 0, 96, 72);
                const translucent = ctx.createImageData(12, 12);
                for (let offset = 0; offset < translucent.data.length; offset += 4) {
                    translucent.data[offset + 3] = 128;
                }
                ctx.putImageData(translucent, 0, 0);
                ctx.fillStyle = '#f2f5f9';
                ctx.fillRect(12, 0, 8, 12);
                ctx.fillStyle = '#f3f5f9';
                ctx.fillRect(20, 0, 8, 12);
                return canvas;
            }
            function canvas() {
                return Object.assign(document.createElement('canvas'), { width: 96, height: 72 });
            }
            const live = canvas(), replay = canvas();
            const reads = [];
            const descriptor = { mode: 'sampled', mapping: options.mapping, accentColors: [accent, composited], source: {
                frameCount: 3, readFrame(index) { reads.push(index); return paint(index, replay); }
            } };

            async function encode(encoder) {
                const exporter = createGifExporter({ encoder, background, repeat: 3 });
                try {
                    for (const [index, duration] of [54, 85, 560].entries()) {
                        const pending = exporter.addFrame(paint(index, live), duration);
                        paint((index + 1) % 3, live);
                        await pending;
                    }
                    return [...new Uint8Array(await (await exporter.finish()).arrayBuffer())];
                } finally {
                    exporter.dispose();
                }
            }

            try {
                const sync = await encode(createGifencEncoder({ ...options, palette: descriptor }));
                const workerOptions = { ...options, timeoutMs: 30000 };
                const raw = await encode(createGifWorkerEncoder({ ...workerOptions, palette: descriptor }));
                const prepared = await encode(createGifWorkerEncoder({ ...workerOptions, workerUrl: '/fixtures/gif-worker-unknown-version.mjs', palette: descriptor }));
                const legacyOptions = { maxColors: 32, timeoutMs: 30000, workerUrl: '/fixtures/gif-worker-legacy-runtime.mjs' };
                const ordinary = await encode(createGifencEncoder(legacyOptions));
                const legacy = await encode(createGifWorkerEncoder(legacyOptions));
                const readsBeforeLegacy = reads.length;
                let legacyError;
                try { await encode(createGifWorkerEncoder({ ...legacyOptions, palette: descriptor })); }
                catch (error) { legacyError = error.name; }
                const readsAfterLegacy = reads.length;

                const cancellations = [];
                for (const boundary of ['palette-sample-v1', 'raw-frame-v1']) {
                    const abort = new AbortController();
                    const reason = new DOMException('sampled Worker cancellation', 'AbortError');
                    const progress = [];
                    const exporter = createGifExporter({
                        encoder: createGifWorkerEncoder({ ...workerOptions, workerUrl: '/fixtures/gif-worker-sampled-entry.mjs?block=' + boundary, palette: descriptor }),
                        background, signal: abort.signal,
                        onProgress: value => progress.push([value.phase, value.framesEncoded])
                    });
                    let entered, sameReason;
                    onEntry = action => { entered = action; abort.abort(reason); };
                    try { await exporter.addFrame(paint(0, live), 54); }
                    catch (error) { sameReason = error === reason; }
                    finally {
                        cancellations.push({ entered, sameReason, state: exporter.state, progress });
                        exporter.dispose();
                        onEntry = undefined;
                    }
                }
                const retry = await encode(createGifWorkerEncoder({ ...workerOptions, palette: descriptor }));
                return { sync, raw, prepared, ordinary, legacy, legacyError, readsBeforeLegacy,
                    readsAfterLegacy, cancellations, retry, traces, reads };
            } finally {
                window.Worker = NativeWorker;
            }
        }, options);

        expect(result.raw).toEqual(result.sync);
        expect(result.prepared).toEqual(result.sync);
        expect(result.retry).toEqual(result.sync);
        expect(result.legacy).toEqual(result.ordinary);
        expect(result.legacyError).toBe('NotSupportedError');
        expect(result.readsBeforeLegacy).toBe(9);
        expect(result.readsAfterLegacy).toBe(9);
        expect(result.reads).toEqual(Array.from({ length: 6 }, () => [0, 1, 2]).flat());

        const [raw, fallback, , rejected, sampleAbort, rawAbort, retry] = result.traces;
        for (const [trace, frameAction, version] of [
            [raw, 'raw-frame-v1', 1], [fallback, 'frame', 99], [retry, 'raw-frame-v1', 1]
        ]) {
            expect(trace.actions).toEqual(['init', 'palette-sample-v1', ...Array(3).fill(frameAction), 'finish']);
            expect(trace.replies[0]).toEqual([options.mapping ? 'sampled-stable-v1' : 'sampled-v1', version, null, null]);
            expect(trace.replies[1]).toEqual([null, null, 1, null]);
            expect(trace.replies.slice(2, 5).map(reply => reply[3]))
                .toEqual(Array(3).fill(version === 1 ? 1 : null));
            expect(trace.transfers).toEqual([
                ['palette-sample-v1', 49152, true], ...Array(3).fill([frameAction, 27648, true])
            ]);
        }
        expect(rejected.actions).toEqual(['init']);
        expect(rejected.transfers).toEqual([]);
        expect(sampleAbort.actions).toEqual(['init', 'palette-sample-v1']);
        expect(rawAbort.actions).toEqual(['init', 'palette-sample-v1', 'raw-frame-v1']);
        expect(result.cancellations).toEqual(['palette-sample-v1', 'raw-frame-v1'].map(entered => ({
            entered, sameReason: true, state: 'aborted', progress: [['aborted', 0]]
        })));
        expect(result.traces.map(trace => trace.terminated)).toEqual(Array(7).fill(1));
        await expect.poll(() => closed.length).toBe(7);
        expect(workers).toHaveLength(7);
        expect(errors).toEqual([]);

        const parsed = parseGIF(Uint8Array.from(result.retry).buffer);
        expect([parsed.lsd.width, parsed.lsd.height]).toEqual([96, 72]);
        expect(parsed.lsd.gct.exists).toBe(true);
        expect(parsed.frames.filter(frame => frame.image?.descriptor.lct.exists)).toEqual([]);
        expect(parsed.frames.find(frame => frame.application).application.blocks[1]).toBe(3);
        const decoded = decompressFrames(parsed, true);
        expect(decoded.map(frame => frame.delay)).toEqual([50, 90, 560]);
        for (const { patch } of decoded) {
            expect([...patch.subarray(0, 4)]).toEqual([115, 120, 125, 255]);
            expect([...patch.subarray(48, 52)]).toEqual([242, 245, 249, 255]);
        }
        expect(decoded[0].patch).not.toEqual(decoded[1].patch);
        expect(decoded[0].patch).toEqual(decoded[2].patch);
    });
}
