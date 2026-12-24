import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { writePngZip } from '@grundyjs/canvas-take/zip';
import { frame, png } from './png-zip.mjs';

const refs = [];
async function collect() {
    for (let i = 0; i < 4; i++) {
        await setImmediate();
        global.gc();
    }
    assert.equal(refs.filter(ref => ref.deref()).length, 0);
}
const frames = {
    [Symbol.asyncIterator]() { return this; },
    async next() {
        const index = refs.length;
        if (index && index % 500 === 0) await collect();
        if (index === 2000) return { done: true };
        const value = frame(index, png());
        refs.push(new WeakRef(value.blob));
        return { done: false, value };
    },
};
const result = await writePngZip(frames, new WritableStream(), { includeTimeline: true });
assert.equal(result.framesWritten, 2000);
await collect();
