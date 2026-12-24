import { test, expect } from '@playwright/test';
import { unpack } from '../fixtures/read-zip.mjs';

test('stream canvas frames to a ZIP and decode extracted PNGs with alpha', async ({ page }) => {
    await page.goto('/');
    const { result, data } = await page.evaluate(async () => {
        const { createPngSequence } = await import('/dist/png.js');
        const { writePngZip } = await import('/dist/zip.js');
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d');
        const frames = createPngSequence({ fps: 30, frameCount: 3, render({ index }) {
            ctx.putImageData(new ImageData(new Uint8ClampedArray([255, 0, 0, 64 + 64 * index]), 1, 1), 0, 0);
            return canvas;
        } });
        const chunks = [];
        const output = new WritableStream({ write(chunk) { chunks.push(chunk); } });
        const result = await writePngZip(frames, output, { includeTimeline: true });
        return { result, data: [...new Uint8Array(await new Blob(chunks).arrayBuffer())] };
    });
    expect(result).toEqual({ mimeType: 'application/zip', bytesWritten: data.length, framesWritten: 3,
        durationUs: 100000, zip64: false });
    const files = unpack(Buffer.from(data));
    const timeline = JSON.parse(files.get('timeline.json').toString());
    expect(timeline.frames.map(f => f.durationUs)).toEqual([33333, 33334, 33333]);
    const pixels = await page.evaluate(async images => {
        const ctx = new OffscreenCanvas(1, 1).getContext('2d');
        const output = [];
        for (const bytes of images) {
            const image = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/png' }));
            ctx.clearRect(0, 0, 1, 1);
            ctx.drawImage(image, 0, 0);
            image.close();
            output.push([...ctx.getImageData(0, 0, 1, 1).data]);
        }
        return output;
    }, timeline.frames.map(f => [...files.get(f.name)]));
    expect(pixels).toEqual([[255, 0, 0, 64], [255, 0, 0, 128], [255, 0, 0, 192]]);
});

test('abort a ZIP after one frame and release both endpoints', async ({ page }) => {
    await page.goto('/');
    const status = await page.evaluate(async () => {
        const { createPngSequence } = await import('/dist/png.js');
        const { writePngZip } = await import('/dist/zip.js');
        const control = new AbortController();
        let aborted = 0, calls = 0;
        const canvas = new OffscreenCanvas(1, 1);
        canvas.getContext('2d');
        const input = createPngSequence({ frameCount: 2, fps: 30, signal: control.signal,
            render() { calls++; return canvas; } });
        const output = new WritableStream({ abort() { aborted++; } });
        try {
            await writePngZip(input, output, { signal: control.signal, onProgress() { control.abort(); } });
        } catch (error) {
            return [error.name, calls, aborted, output.locked, (await input.next()).done];
        }
    });
    expect(status).toEqual(['AbortError', 1, 1, false, true]);
});
