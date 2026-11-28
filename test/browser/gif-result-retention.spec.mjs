import { expect, test } from '@playwright/test';

test('finished and disposed GIF exporters release the returned Blob', async ({ page }) => {
    const workers = [];
    const closed = [];
    page.on('worker', worker => {
        workers.push(worker);
        worker.on('close', () => closed.push(worker));
    });
    await page.goto('/worker-fixture.html', { waitUntil: 'domcontentloaded' });
    await page.evaluate(async () => {
        const { height, makePixels, prepareGifResultRetention, width } = await import('/fixtures/gif-result-retention.mjs');
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        canvas.getContext('2d', { willReadFrequently: true }).putImageData(new ImageData(makePixels(), width, height), 0, 0);
        window.gifResultProbe = await prepareGifResultRetention(canvas);
    });
    async function collect() {
        await page.requestGC();
        return page.evaluate(() => window.gifResultProbe.inspect());
    }
    await expect.poll(async () => (await collect()).filter(row => row.live).map(row => row.disposition))
        .toEqual(['caller-owned']);
    await page.evaluate(() => window.gifResultProbe.releaseControl());
    await expect.poll(async () => (await collect()).filter(row => row.live)).toEqual([]);
    const states = await page.evaluate(() => window.gifResultProbe.inspect().map(row => row.state));
    expect(states.filter(state => state === 'disposed')).toHaveLength(4);
    expect(states.filter(state => state === 'finished')).toHaveLength(5);
    expect(workers).toHaveLength(4);
    await expect.poll(() => closed.length).toBe(4);
});
