import { test, expect } from '@playwright/test';

test('scene preview keeps the current cue when changing endings and allows backward seeks', async ({page}) => {
    await page.goto('/examples/scenes.html');
    const status = page.locator('output');
    await expect(page.locator('canvas')).toHaveCount(2);
    await page.getByRole('button', {name:/Turn/}).click();
    await expect(status).toHaveText('3.50s / 9.75s · route');
    await page.getByRole('button', {name:/Ending/}).click();
    await expect(status).toHaveText('6.25s / 9.75s · profile');
    await page.getByRole('combobox').selectOption({label:'Rutube'});
    await expect(status).toHaveText('6.25s / 8.50s · description');
    await page.getByRole('button', {name:/Start/}).click();
    await expect(status).toHaveText('0.00s / 8.50s · intro');
});

for (const kind of ['HTMLCanvasElement', 'OffscreenCanvas']) {
    test('PNG snapshots, alpha and timing on ' + kind, async ({ page }) => {
        await page.goto('/');
        const result = await page.evaluate(async kind => {
            const { createPngSequence } = await import('/dist/png.js');
            const canvas = kind === 'OffscreenCanvas' ? new OffscreenCanvas(2, 1) : document.createElement('canvas');
            canvas.width = 2;
            canvas.height = 1;
            const ctx = canvas.getContext('2d');
            const frames = createPngSequence({ fps: 24000 / 1001, frameCount: 3, render({ index }) {
                ctx.clearRect(0, 0, 2, 1);
                ctx.fillStyle = ['#ff0000', '#00ff00', '#0000ff'][index];
                ctx.fillRect(0, 0, 1, 1);
                ctx.putImageData(new ImageData(new Uint8ClampedArray([255, 0, 0, 128]), 1, 1), 1, 0);
                return canvas;
            } });
            const images = [];
            for await (const frame of frames) images.push(frame);
            // Decode only after overwriting the original surface.
            ctx.clearRect(0, 0, 2, 1);
            const decoded = [];
            for (const { index, blob, timestampUs, durationUs } of images) {
                const bitmap = await createImageBitmap(blob);
                try {
                    ctx.clearRect(0, 0, 2, 1);
                    ctx.drawImage(bitmap, 0, 0);
                    decoded.push([index, blob.type, bitmap.width, bitmap.height, timestampUs, durationUs,
                        ...ctx.getImageData(0, 0, 2, 1).data]);
                } finally { bitmap.close(); }
            }
            return decoded;
        }, kind);
        expect(result).toEqual([
            [0, 'image/png', 2, 1, 0, 41708, 255, 0, 0, 255, 255, 0, 0, 128],
            [1, 'image/png', 2, 1, 41708, 41709, 0, 255, 0, 255, 255, 0, 0, 128],
            [2, 'image/png', 2, 1, 83417, 41708, 0, 0, 255, 255, 255, 0, 0, 128],
        ]);
    });
}

test('PNG example can cancel and restart without retaining stale download links', async ({ page }) => {
    await page.goto('/examples/png.html');
    await page.locator('#start').click();
    await page.locator('#cancel').click();
    await expect(page.locator('output')).toHaveText('Cancelled');
    await page.locator('#start').click();
    await expect(page.locator('a')).toBeHidden();
    await expect(page.locator('output')).toHaveText('48 frames decoded · 2 seconds');
    await expect(page.locator('a')).toHaveAttribute('download', 'frame-000047.png');
    await expect(page.locator('a')).toBeVisible();
});
