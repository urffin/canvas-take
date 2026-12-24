import { createGifExporter } from '@grundyjs/canvas-take/gif';
import { createGifencEncoder } from '@grundyjs/canvas-take/gif/gifenc';
import { createGifWorkerEncoder } from '@grundyjs/canvas-take/gif/worker';

const width = 24, height = 18;
const background = [230, 240, 250];
const accentColors = [[242, 245, 249], [115, 120, 125]];

function makeCanvas() {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    return { canvas, context: canvas.getContext('2d', { willReadFrequently: true }) };
}

function paint({ canvas, context }, index) {
    context.fillStyle = ['#293c57', '#d28061', '#2a6240'][index];
    context.fillRect(0, 0, width, height);
    context.fillStyle = '#f2f5f9';
    context.fillRect(1, 0, 5, 6);
    const translucent = context.createImageData(1, 1);
    translucent.data[3] = 128;
    context.putImageData(translucent, 0, 0);
    return canvas;
}

export function attachGifFixture(copiedWorkerUrl) {
    window.runSampledGif = async mode => {
        const live = makeCanvas(), replay = makeCanvas();
        const reads = [];
        const palette = { mode: 'sampled', mapping: 'stable', accentColors, source: {
            frameCount: 3,
            async readFrame(index, signal) {
                signal.throwIfAborted();
                reads.push(index);
                return paint(replay, index);
            }
        } };
        const options = { maxColors: 64, quality: 'fast', dither: 'bayer-4x4', palette };
        const sync = createGifencEncoder(options);
        const worker = createGifWorkerEncoder({ ...options, ...(mode === 'copied' ? { workerUrl: copiedWorkerUrl } : {}) });
        async function encode(encoder, signal, onProgress) {
            const exportGif = createGifExporter({ encoder, repeat: 3, background, signal, onProgress });
            try {
                for (const [index, duration] of [54, 85, 560].entries()) {
                    const frame = exportGif.addFrame(paint(live, index), duration);
                    paint(live, (index + 1) % 3);
                    await frame;
                }
                const blob = await exportGif.finish();
                return [...new Uint8Array(await blob.arrayBuffer())];
            } finally {
                exportGif.dispose();
            }
        }
        const expected = await encode(sync);
        const abort = new AbortController();
        const reason = new DOMException('Cancelled packed GIF', 'AbortError');
        const progress = [];
        let originalReason = false;
        try {
            await encode(worker, abort.signal, event => {
                progress.push([event.phase, event.framesEncoded]);
                if (event.phase === 'encoding') abort.abort(reason);
            });
        } catch (error) {
            if (error !== reason) throw error;
            originalReason = true;
        }
        return { expected, retry: await encode(worker), originalReason, progress, reads };
    };
    return () => { delete window.runSampledGif; };
}
