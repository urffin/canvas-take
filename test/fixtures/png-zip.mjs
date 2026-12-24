import { deflateSync } from 'node:zlib';
import { chunk } from './apng-controller.mjs';

export function png(alpha = 128, padding = 0) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(1, 0);
    header.writeUInt32BE(1, 4);
    header.set([8, 6], 8);
    const pixels = deflateSync(Buffer.from([0, 255, 0, 0, alpha]));
    return new Blob([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
        chunk('IHDR', header),
        ...(padding ? [chunk('tEXt', Buffer.concat([Buffer.from('note\0'), Buffer.alloc(padding, 97)]))] : []),
        chunk('IDAT', pixels),
        chunk('IEND', Buffer.alloc(0)),
    ], { type: 'image/png' });
}

export function frame(index = 0, blob = png()) {
    return { index, width: 1, height: 1, timestampUs: index * 1000, durationUs: 1000, blob };
}

export async function* source(count, blob = png()) {
    for (let i = 0; i < count; i++) yield frame(i, blob);
}
