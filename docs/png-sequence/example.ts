import { createPngSequence } from '@grundyjs/canvas-take/png';

export async function exportFrames(
    canvas: HTMLCanvasElement,
    save: (name: string, png: Blob, signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
    progress: (saved: number, total: number) => void,
) {
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('2D canvas unavailable');
    const frameCount = 60;
    const frames = createPngSequence({
        frameCount, fps: 30, signal, maxFramePixels: 1920 * 1080,
        render({ index }) {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.fillStyle = '#3068dc';
            const x = (canvas.width - 16) * index / (frameCount - 1);
            ctx.fillRect(x, 0, 16, canvas.height);
            return canvas;
        },
    });

    for await (const { index, blob } of frames) {
        const name = `frame-${String(index).padStart(6, '0')}.png`;
        await save(name, blob, signal);
        progress(index + 1, frameCount);
    }
}

export async function firstImage(canvas: OffscreenCanvas): Promise<Blob> {
    const frames = createPngSequence({
        frameCount: 1, fps: 1, render: async () => canvas,
    });
    try {
        const result = await frames.next();
        if (result.done) throw new Error('Missing frame');
        return result.value.blob;
    } finally {
        await frames.return();
    }
}
