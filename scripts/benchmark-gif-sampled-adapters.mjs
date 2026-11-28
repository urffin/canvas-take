import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { cpus, release } from 'node:os';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { NodeModuleWorker } from '../test/fixtures/node-module-worker.mjs';

const root = new URL('../', import.meta.url);
const dir = new URL('benchmark-results/gif-sampled-adapters/', root);
const client = new URL('node-client.mjs', dir);
const file = new URL('node-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json', dir);
assert.equal(typeof global.gc, 'function', 'Run with node --expose-gc');
const args = process.argv.slice(2);
assert(args.length <= 1 && args.every(arg => arg === '--quick'), 'Use --quick for a smoke run');
const quick = args.includes('--quick');
const settings = { timings: quick ? 1 : 5, memory: quick ? 1 : 3, cancels: quick ? 1 : 7, cycles: quick ? 1 : 6 };
const modes = ['per-frame-sync', 'sampled-sync', 'reference', 'sampled-worker', 'per-frame-worker'];
const sampled = ['sampled-sync', 'sampled-worker'];
const long = { label: 'long-scene-cut', scene: 'scene-cut', width: 640, height: 360, count: 96 };
const cases = quick ? [long] : [
    ...['flat-text', 'moving-gradient', 'scene-cut', 'same-blue'].map(scene => ({ label: scene, scene, width: 320, height: 180, count: 16 })),
    long
];
const accents = [[242, 245, 249], [98, 212, 185], [173, 194, 215], [249, 218, 112]];
const report = { status: 'running', commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    packageVersion: JSON.parse(await readFile(new URL('package.json', root), 'utf8')).version,
    node: process.version, cpu: cpus()[0].model.trim(), os: release(), cases, modes, settings, quick,
    timing: [], memory: [], cancellation: [], retained: [], hashes: {} };
await mkdir(dir, { recursive: true });

const expectedGraph = {
    'gif.js': ['dist/gif.js'],
    'gifenc.js': ['dist/gifenc.js'],
    'gif-worker.js': ['dist/gif-worker.js'],
    'gif-worker-runtime.js': ['dist/gif-worker-runtime.js', 'dist/gifenc.js']
};
report.graph = {};
for (const [asset, expected] of Object.entries(expectedGraph)) {
    const { metafile } = await build({ absWorkingDir: fileURLToPath(root), entryPoints: ['dist/' + asset],
        write: false, bundle: true, metafile: true, platform: 'browser', format: 'esm' });
    const imports = Object.keys(metafile.inputs).sort();
    assert.deepEqual(imports, expected);
    report.graph[asset] = imports;
}
await build({ absWorkingDir: fileURLToPath(root), entryPoints: ['benchmarks/gif-sampled-adapters.mjs'],
    bundle: true, format: 'esm', platform: 'node', outfile: fileURLToPath(client), plugins: [{
        name: 'local-dist', setup(builder) {
            builder.onResolve({ filter: /^\/dist\// }, ({ path }) => ({ path: fileURLToPath(new URL(path.slice(1), root)) }));
        }
    }] });
const workers = new Set();
globalThis.window = globalThis;
globalThis.Worker = class extends NodeModuleWorker {
    constructor() { super(new URL('dist/gif-worker-runtime.js', root)); workers.add(this); }
};
globalThis.ImageData = class { constructor(data) { this.data = data; } };
globalThis.document = { createElement() {
    let data;
    const ctx = { putImageData(image) { data = image.data; }, getImageData() { return { data: data.slice() }; } };
    return { getContext() { return ctx; } };
} };
await import(client.href);
const bench = window.sampledBenchmark;
async function run(clip, mode, options = {}) {
    const row = await bench.run({ ...clip, mode, maxColors: 64, accents, ...options });
    await Promise.all([...workers].map(async worker => {
        assert(worker.exited, 'Worker was not terminated');
        await worker.exited;
        workers.delete(worker);
    }));
    return row;
}
const save = () => writeFile(file, JSON.stringify(report, null, 2) + '\n');
const ordered = (list, round) => round % 2 ? [...list].reverse() : list;
async function verifyHash(clip, mode, row) {
    const output = await bench.output();
    const key = clip.label + '/' + (mode.startsWith('per-frame') ? 'per-frame' : 'sampled');
    assert.equal(output.size, row.size);
    report.hashes[key] ??= output.sha256;
    assert.equal(output.sha256, report.hashes[key]);
}
async function profileCheckpoint() {
    global.gc(); await new Promise(setImmediate); global.gc();
    return { rss: process.memoryUsage.rss(), arrayBuffers: process.memoryUsage().arrayBuffers };
}
function checkReferences(held) {
    // Observe finished result Blobs separately from frame, sample and transport buffers.
    for (const { state, outputBlobs, ...refs } of held) for (const [name, ref] of Object.entries(refs)) {
        assert.equal(ref.live, 0, state + ' kept ' + name);
    }
}
for (const clip of cases) {
    for (let round = -1; round < settings.timings; round++) for (const mode of ordered(modes, round)) {
        const row = await run(clip, mode);
        await verifyHash(clip, mode, row);
        if (round >= 0) report.timing.push({ label: clip.label, mode, round, ...row });
    }
    console.log('timing', clip.label);
    await save();
}
for (let round = 0; round < settings.cancels; round++) for (const mode of ordered(sampled, round)) {
    const row = await run(long, mode, { cancel: true });
    report.cancellation.push({ mode, round, ...row.abort });
}
const sampler = new Worker(`
    const { parentPort } = require('node:worker_threads');
    let samples, timer;
    parentPort.on('message', enabled => {
        if (enabled) {
            samples = [process.memoryUsage.rss()];
            timer = setInterval(() => samples.push(process.memoryUsage.rss()), 20);
            parentPort.postMessage(true);
        } else {
            clearInterval(timer);
            parentPort.postMessage(samples);
        }
    });`, { eval: true, execArgv: [] });
const sample = action => new Promise(resolve => { sampler.once('message', resolve); sampler.postMessage(action); });
try {
    for (const clip of cases) {
        for (let round = 0; round < settings.memory; round++) for (const mode of ordered(modes, round)) {
            const before = await profileCheckpoint();
            await sample(true);
            const row = await run(clip, mode, { profile: true, retain: true });
            const samples = await sample(false);
            bench.discardOutput();
            const held = await profileCheckpoint();
            const refs = bench.references();
            checkReferences(refs);
            bench.release();
            const after = await profileCheckpoint();
            const withPalette = !mode.startsWith('per-frame');
            assert.deepEqual(row.stats.sampleAllocations, withPalette ? [65536] : []);
            assert.deepEqual(row.stats.sampleTransfers, mode === 'sampled-worker' ? [65536] : []);
            report.memory.push({ label: clip.label, mode, round, before, samples, held, after, refs: refs[0], stats: row.stats,
                peakDeltaBytes: Math.max(before.rss, held.rss, ...samples) - before.rss });
        }
        console.log('memory', clip.label);
        await save();
    }
    for (const mode of sampled) {
        const baseline = await profileCheckpoint();
        for (let cycle = 0; cycle < settings.cycles; cycle++) for (const cancel of [false, true]) {
            const row = await run(long, mode, { profile: true, retain: true, cancel });
            if (!cancel) await verifyHash(long, mode, row);
            const checkpoint = await profileCheckpoint();
            const refs = bench.references();
            checkReferences(refs);
            report.retained.push({ mode, cycle, cancel, baseline, checkpoint, refs: refs.at(-1), stats: row.stats });
        }
        bench.release();
        report.retained.at(-1).afterRelease = await profileCheckpoint();
        console.log('retained', mode);
    }
    report.status = 'complete';
} finally {
    await sampler.terminate();
    await save();
}
console.log(fileURLToPath(file));
