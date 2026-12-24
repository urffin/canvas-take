import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { createPngSequence } from '@grundyjs/canvas-take/png';

function makeRun() {
    const canvas = {
        width: 1, height: 1, getContext() {},
        async convertToBlob() { return new Blob(['frame'], { type: 'image/png' }); }
    };
    return {
        canvas: new WeakRef(canvas),
        sequence: createPngSequence({ frameCount: 1000, fps: 24, render: () => canvas })
    };
}

async function discard(sequence, count) {
    const refs = [];
    for (let i = 0; i < count; ++i) {
        const { value } = await sequence.next();
        refs.push(new WeakRef(value.blob));
    }
    return refs;
}

async function collect() {
    for (let i = 0; i < 4; ++i) {
        await setImmediate();
        global.gc();
    }
}

const run = makeRun();
const refs = await discard(run.sequence, 999);
await collect();
assert.ok(run.canvas.deref(), 'An active renderer needs its canvas');
assert.equal(refs.filter(ref => ref.deref()).length, 0, 'Discarded images are collectable mid-sequence');
const last = await discard(run.sequence, 1);
const early = makeRun();
await early.sequence.return();
await collect();
assert.equal(run.canvas.deref(), undefined);
assert.equal(early.canvas.deref(), undefined);
assert.equal(last[0].deref(), undefined);
assert.ok((await run.sequence.next()).done && (await early.sequence.next()).done);
