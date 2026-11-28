import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import { NodeModuleWorker } from './node-module-worker.mjs';
import { height, makePixels, prepareGifResultRetention, width } from './gif-result-retention.mjs';

const workers = [];
globalThis.Worker = class extends NodeModuleWorker {
    constructor(url) {
        super(url);
        workers.push(this);
    }
};

const data = makePixels();
const canvas = { width, height, getContext: () => ({ getImageData: () => ({ data }) }) };
const probe = await prepareGifResultRetention(canvas);
assert.equal(workers.length, 4);
await Promise.all(workers.map(worker => {
    assert.ok(worker.exited, 'The GIF Worker must terminate at finish');
    return worker.exited;
}));
async function collect() {
    for (let attempt = 0; attempt < 5; attempt++) {
        await setImmediate();
        global.gc();
    }
    return probe.inspect();
}
const held = await collect();
assert.equal(held.filter(row => row.live && row.disposition === 'caller-owned').length, 1);
assert.deepEqual(held.filter(row => row.live && row.disposition !== 'caller-owned'), []);
probe.releaseControl();
assert.deepEqual((await collect()).filter(row => row.live), []);
assert.equal(probe.inspect().filter(row => row.state === 'disposed').length, 4);
assert.equal(probe.inspect().filter(row => row.state === 'finished').length, 5);
console.log('9 Blob results collected with the terminal exporters held');
