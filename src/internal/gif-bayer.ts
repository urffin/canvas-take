const bayer4 = [
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5
].map(rank => (rank + 0.5) / 16);

// Use the same RGB buckets as gifenc's RGB565 and RGB444 paths.
const rgb565 = (r: number, g: number, b: number) => ((r << 8) & 0xf800) | ((g << 2) & 0x03e0) | (b >> 3);
const rgb444 = (r: number, g: number, b: number) => ((r >> 4) << 8) | (g & 0xf0) | (b >> 4);
const rgb888 = (r: number, g: number, b: number) => (r << 16) | (g << 8) | b;

function nearestIndices(r: number, g: number, b: number, palette: number[][]): number {
    let first = 0, second = 0;
    let firstDistance = Infinity, secondDistance = Infinity;
    for (let i = 0; i < palette.length; i++) {
        const [pr, pg, pb] = palette[i];
        const distance = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2;
        // Like gifenc, prefer the last entry on a tie.
        if (distance <= firstDistance) {
            second = first;
            secondDistance = firstDistance;
            first = i;
            firstDistance = distance;
        } else if (distance <= secondDistance) {
            second = i;
            secondDistance = distance;
        }
    }

    return (first << 8) | second;
}

function nearestPair(r: number, g: number, b: number, palette: number[][]) {
    const pair = nearestIndices(r, g, b, palette);
    const first = pair >>> 8, second = pair & 255;
    const [pr, pg, pb] = palette[first];
    const [sr, sg, sb] = palette[second];
    const dr = sr - pr, dg = sg - pg, db = sb - pb;
    return { first, second, pr, pg, pb, dr, dg, db, lengthSquared: dr * dr + dg * dg + db * db };
}

/** Clip-local mapping. The first pixel to visit a bucket must not determine its colors. */
export function createStablePaletteMapper(palette: number[][], format: 'rgb565' | 'rgb444', bayer: boolean) {
    if (palette.length === 1) return (_data: Uint8ClampedArray, w: number, h: number) => new Uint8Array(w * h);
    const full = format === 'rgb565';
    const keyOf = full ? rgb565 : rgb444;
    const colors = Uint32Array.from(palette, ([r, g, b]) => rgb888(r, g, b));
    const exact = new Map<number, number>();
    if (bayer) for (const [i, rgb] of colors.entries()) exact.set(rgb, i);
    // gifenc leaves bit 10 unused in RGB565. All three components have 32 buckets.
    const pairs = new Uint16Array(full ? 32768 : 4096);
    return (data: Uint8ClampedArray, width: number, height: number) => {
        const indices = new Uint8Array(width * height);
        for (let pixel = 0, offset = 0; pixel < indices.length; pixel++, offset += 4) {
            const r = data[offset], g = data[offset + 1], b = data[offset + 2];
            if (bayer) {
                const match = exact.get(rgb888(r, g, b));
                if (match !== undefined) { indices[pixel] = match; continue; }
            }
            const key = keyOf(r, g, b);
            const slot = full ? ((key >>> 11) << 10) | (key & 1023) : key;
            // A pair contains distinct indices, so zero always means empty.
            let pair = pairs[slot];
            if (!pair) {
                const mask = full ? 248 : 240, half = full ? 4 : 8;
                pair = pairs[slot] = nearestIndices((r & mask) + half, (g & mask) + half, (b & mask) + half, palette);
            }
            const first = pair >>> 8, second = pair & 255;
            if (!bayer) { indices[pixel] = first; continue; }
            const a = colors[first], bColor = colors[second];
            const pr = a >>> 16, pg = (a >>> 8) & 255, pb = a & 255;
            const dr = (bColor >>> 16) - pr, dg = ((bColor >>> 8) & 255) - pg, db = (bColor & 255) - pb;
            const projection = (r - pr) * dr + (g - pg) * dg + (b - pb) * db;
            const phase = ((Math.floor(pixel / width) & 3) << 2) | ((pixel % width) & 3);
            indices[pixel] = projection > bayer4[phase] * (dr * dr + dg * dg + db * db) ? second : first;
        }
        return indices;
    };
}

export function applyBayerPalette(data: Uint8ClampedArray, palette: number[][],
    format: 'rgb565' | 'rgb444', width: number, height: number): Uint8Array {
    const indices = new Uint8Array(width * height);
    if (palette.length === 1) return indices;

    const exact = new Map<number, number>();
    for (const [index, [r, g, b]] of palette.entries()) exact.set(rgb888(r, g, b), index);
    const bucketKey = format === 'rgb565' ? rgb565 : rgb444;
    let pairs: (ReturnType<typeof nearestPair> | undefined)[] | undefined;
    let pixel = 0;
    for (let y = 0; y < height; y++) {
        const row = (y & 3) * 4;
        for (let x = 0; x < width; x++, pixel++) {
            const offset = pixel * 4;
            const r = data[offset], g = data[offset + 1], b = data[offset + 2];
            const exactIndex = exact.get(rgb888(r, g, b));
            if (exactIndex !== undefined) {
                indices[pixel] = exactIndex;
                continue;
            }

            // Only non-exact pixels nominate bucket representatives. Flat frames with
            // exact colors never allocate the pair cache.
            pairs ??= new Array(format === 'rgb565' ? 65536 : 4096);
            const key = bucketKey(r, g, b);
            const pair = pairs[key] ??= nearestPair(r, g, b, palette);
            const projection = (r - pair.pr) * pair.dr + (g - pair.pg) * pair.dg + (b - pair.pb) * pair.db;
            indices[pixel] = projection > bayer4[row + (x & 3)] * pair.lengthSquared ? pair.second : pair.first;
        }
    }
    return indices;
}
