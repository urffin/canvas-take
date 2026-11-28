import { createGifExporter } from '../../dist/gif.js';
import { createGifencEncoder } from '../../dist/gifenc.js';
import { createGifWorkerEncoder } from '../../dist/gif-worker.js';

export const width = 80, height = 72;

export function makePixels() {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) {
        data[i] = (i * 37) % 251;
        data[i + 1] = (i * 83) % 253;
        data[i + 2] = (i * 13) % 239;
        data[i + 3] = 255;
    }
    return data;
}

export async function prepareGifResultRetention(canvas) {
    const sampling = { mode: 'sampled', source: { frameCount: 2, readFrame: () => canvas } };
    const options = { maxColors: 64 };
    const encoders = [
        ['sync', createGifencEncoder(options)],
        ['worker', createGifWorkerEncoder(options)],
        ['sampled-sync', createGifencEncoder({ ...options, palette: sampling })],
        ['sampled-worker', createGifWorkerEncoder({ ...options, palette: sampling })]
    ];
    const handles = [];
    let control, controlRef;
    for (const [adapter, encoder] of encoders) {
        for (const disposition of ['finished', 'disposed', 'caller-owned']) {
            // The rest of the probe only keeps the returned Blob through a WeakRef.
            if (disposition === 'caller-owned' && controlRef) continue;
            const gif = createGifExporter({ encoder });
            await gif.addFrame(canvas, 80);
            await gif.addFrame(canvas, 560);
            const blob = await gif.finish();
            if (blob.type !== 'image/gif' || await blob.slice(0, 6).text() !== 'GIF89a') {
                throw new Error('Expected a GIF export');
            }
            if (disposition === 'disposed') gif.dispose();
            const ref = new WeakRef(blob);
            handles.push({ gif, ref, adapter, disposition, size: blob.size });
            if (disposition === 'caller-owned') {
                control = blob;
                controlRef = ref;
            }
        }
    }
    return {
        inspect() {
            return handles.map(({ gif, ref, adapter, disposition, size }) => ({
                adapter, disposition, size, state: gif.state,
                live: ref === controlRef && control !== undefined ? ref.deref() === control : ref.deref() !== undefined
            }));
        },
        releaseControl() { control = undefined; }
    };
}
