import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { cpus, platform, release, totalmem } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium, firefox } from '@playwright/test';
import { build } from 'esbuild';
import { accents, clips, long, modes, ordered, sampleBytes, sampled, studySettings } from './lib/gif-sampled-study.mjs';
import { sampleBrowserMemory } from './lib/gif-worker-memory.mjs';

const engineByName = { chromium, firefox };
const args = process.argv.slice(2);
assert(args.every(arg => ['--quick', '--chromium', '--firefox'].includes(arg)) &&
    args.filter(arg => arg !== '--quick').length <= 1, 'Usage: [--quick] [--chromium | --firefox]');
const quick = args.includes('--quick');
const requested = args.find(arg => arg !== '--quick');
const engines = requested ? [requested.slice(2)] : Object.keys(engineByName);
const root = new URL('../', import.meta.url);
const output = new URL('benchmark-results/gif-sampled-adapters/', root);
const startedAt = new Date().toISOString();
const file = new URL('browser-' + startedAt.replace(/[:.]/g, '-') + (quick ? '-quick' : '') + '.json', output);
const selected = quick ? [long] : clips;
const settings = studySettings(quick);
const report = { status: 'running', startedAt, quick, settings, clips: selected, modes, cpu: cpus()[0].model.trim(),
    os: platform() + ' ' + release(), totalMemoryBytes: totalmem(), node: process.version,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
    packageVersion: JSON.parse(await readFile(new URL('package.json', root), 'utf8')).version,
    assets: {}, browsers: {} };
await mkdir(output, { recursive: true });
const save = () => writeFile(file, JSON.stringify(report, null, 2) + '\n');
console.log(fileURLToPath(file));

const routes = new Map([['/', { type: 'text/html',
    body: '<!doctype html><meta charset="utf-8"><title>GIF adapter benchmark</title><script type="module" src="/benchmark.js"></script>' }]]);
for (const name of ['gif.js', 'gifenc.js', 'gif-worker.js', 'gif-worker-runtime.js']) {
    const body = await readFile(new URL('dist/' + name, root));
    routes.set('/dist/' + name, { type: 'text/javascript', body });
    report.assets[name] = createHash('sha256').update(body).digest('hex');
}
const adapterImports = ['/dist/gif-worker.js', '/dist/gif.js', '/dist/gifenc.js'];
const client = await build({ absWorkingDir: fileURLToPath(root), entryPoints: ['benchmarks/gif-sampled-adapters.mjs'],
    platform: 'browser', bundle: true, format: 'esm', target: 'es2022', write: false, metafile: true, external: adapterImports,
    plugins: [{
        name: 'browser-benchmark-assert',
        setup(builder) {
            builder.onResolve({ filter: /^node:assert\/strict$/ }, () => ({ path: 'assert', namespace: 'browser-benchmark' }));
            builder.onLoad({ filter: /.*/, namespace: 'browser-benchmark' }, () => ({
                contents: 'export default { ok(test, message) { if (!test) throw new Error(message); } };'
            }));
        }
    }] });
const imports = Object.values(client.metafile.outputs).flatMap(entry => entry.imports.map(item => item.path)).sort();
assert.deepEqual(imports, adapterImports);
routes.set('/benchmark.js', { type: 'text/javascript', body: client.outputFiles[0].text });

const server = createServer((request, response) => {
    const route = routes.get(new URL(request.url, 'http://127.0.0.1').pathname);
    if (!route) { response.writeHead(request.url === '/favicon.ico' ? 204 : 404).end(); return; }
    response.writeHead(200, {
        'Content-Type': route.type, 'Content-Length': Buffer.byteLength(route.body),
        'Cache-Control': 'no-store', 'Content-Security-Policy': "worker-src 'self'",
        'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp'
    }).end(route.body);
});

async function measure(name) {
    const measurements = report.browsers[name] = { timing: [], cancellation: [], memory: [], retained: [],
        dumpFailures: [], hashes: {}, workers: { opened: 0, closed: 0 } };
    const browser = await engineByName[name].launch({ timeout: 90000 });
    try {
        measurements.version = browser.version();
        const page = await browser.newPage();
        const liveWorkers = new Set(), errors = [];
        const startup = [];
        const observeResponse = response => startup.push([new URL(response.url()).pathname, response.status()]);
        const observeFailure = request => startup.push([new URL(request.url()).pathname, request.failure()?.errorText]);
        page.on('response', observeResponse);
        page.on('requestfailed', observeFailure);
        page.on('pageerror', error => errors.push(error.message));
        page.on('worker', worker => {
            measurements.workers.opened++;
            liveWorkers.add(worker);
            worker.on('close', () => { measurements.workers.closed++; liveWorkers.delete(worker); });
        });
        try {
            await page.goto('http://127.0.0.1:' + server.address().port, { waitUntil: 'domcontentloaded', timeout: 60000 });
            await page.waitForFunction(() => !!window.sampledBenchmark, undefined, { timeout: 60000 });
        } finally {
            page.off('response', observeResponse);
            page.off('requestfailed', observeFailure);
            measurements.startup = { requests: startup, errors: [...errors] };
        }
        async function workersClosed() {
            for (let attempt = 0; liveWorkers.size && attempt < 100; attempt++) await delay(20);
            assert.equal(liveWorkers.size, 0, 'Worker did not close');
            assert.equal(measurements.workers.opened, measurements.workers.closed);
            assert.deepEqual(errors, []);
        }
        async function run(clip, mode, extra = {}) {
            const previous = measurements.workers.opened;
            const row = await page.evaluate(input => window.sampledBenchmark.run(input), {
                ...clip, mode, accents, maxColors: 64, ...extra
            });
            await workersClosed();
            assert.equal(measurements.workers.opened - previous, mode.endsWith('-worker') ? 1 : 0);
            return row;
        }
        async function verifyOutput(clip, mode, row) {
            const output = await page.evaluate(() => window.sampledBenchmark.output());
            const key = clip.label + '/' + (mode.startsWith('per-frame') ? 'per-frame' : 'sampled');
            assert.equal(output.size, row.size);
            measurements.hashes[key] ??= output.sha256;
            assert.equal(output.sha256, measurements.hashes[key], key);
        }
        async function gc() {
            await page.requestGC();
            await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
            await page.requestGC();
        }
        async function references(length) {
            for (let attempt = 0; attempt < 4; attempt++) {
                await gc();
                const held = await page.evaluate(() => window.sampledBenchmark.references());
                assert.equal(held.length, length);
                if (held.every(({ state, ...refs }) => Object.values(refs).every(ref => ref.live === 0))) return held;
            }
            throw new Error('Memory probe found live references on held terminal exporters');
        }
        const releaseHandles = () => page.evaluate(() => window.sampledBenchmark.release());

        for (const clip of selected) {
            for (let round = -1; round < settings.timings; round++) for (const mode of ordered(modes, round)) {
                const row = await run(clip, mode);
                await verifyOutput(clip, mode, row);
                if (round >= 0) measurements.timing.push({ label: clip.label, round, mode, ...row });
            }
            console.log(name, 'timing', clip.label);
            await save();
        }
        for (let round = 0; round < settings.cancels; round++) for (const mode of ordered(sampled, round)) {
            const row = await run(long, mode, { cancel: true });
            measurements.cancellation.push({ round, mode, ...row.abort });
        }
        console.log(name, 'cancellation');
        await save();

        let dump;
        if (name === 'chromium') {
            const browserCdp = await browser.newBrowserCDPSession();
            const pageCdp = await page.context().newCDPSession(page);
            dump = () => sampleBrowserMemory(browserCdp, pageCdp, {
                onFailure: failure => measurements.dumpFailures.push(failure)
            });
            await gc();
            const baseline = await dump();
            await page.evaluate(() => { window.gifMemoryControl = new Uint8Array(16 * 1024 * 1024); });
            await gc();
            const allocated = await dump();
            await page.evaluate(() => { delete window.gifMemoryControl; });
            await gc();
            const released = await dump();
            measurements.calibration = {
                added: allocated.heap.backingStorageSize - baseline.heap.backingStorageSize,
                remaining: released.heap.backingStorageSize - baseline.heap.backingStorageSize
            };
            assert(measurements.calibration.added >= 16 * 1024 * 1024);
            assert(Math.abs(measurements.calibration.remaining) < 1024 * 1024);

            for (const clip of selected) {
                for (let round = 0; round < settings.memory; round++) for (const mode of ordered(modes, round)) {
                    await gc();
                    const before = await dump();
                    let active = true;
                    const samples = [];
                    const work = run(clip, mode, { profile: true, retain: true }).finally(() => { active = false; });
                    const sampling = (async () => {
                        while (active) {
                            samples.push(await dump());
                            if (active) await delay(25);
                        }
                    })();
                    const [row] = await Promise.all([work, sampling]);
                    await verifyOutput(clip, mode, row);
                    const [refs] = await references(1);
                    const held = await dump();
                    await releaseHandles();
                    await gc();
                    const after = await dump();
                    assert.deepEqual(row.stats.sampleAllocations, mode.startsWith('per-frame') ? [] : [sampleBytes]);
                    assert.deepEqual(row.stats.sampleTransfers, mode === 'sampled-worker' ? [sampleBytes] : []);
                    assert.equal(refs.liveReadbacks.created, clip.count);
                    assert.equal(refs.replayReadbacks.created, mode.startsWith('per-frame') ? 0 : 4);
                    if (mode.endsWith('-worker')) assert.deepEqual(row.stats.frameActions, { 'raw-frame-v1': clip.count });
                    assert(samples.length > 0, 'No process memory samples');
                    const peak = Math.max(before.privateFootprintBytes, held.privateFootprintBytes,
                        ...samples.map(sample => sample.privateFootprintBytes));
                    measurements.memory.push({ label: clip.label, mode, round, before, samples, held, after, refs,
                        stats: row.stats, peakDeltaBytes: peak - before.privateFootprintBytes });
                }
                console.log(name, 'memory', clip.label);
                await save();
            }
        }
        for (const mode of sampled) {
            await gc();
            const baseline = await dump?.();
            let count = 0;
            for (let cycle = 0; cycle < settings.cycles; cycle++) for (const cancel of [false, true]) {
                const row = await run(long, mode, { profile: true, retain: true, cancel });
                if (!cancel) await verifyOutput(long, mode, row);
                const refs = await references(++count);
                const checkpoint = await dump?.();
                measurements.retained.push({ mode, cycle, cancel, baseline, checkpoint, refs: refs.at(-1), stats: row.stats });
            }
            await releaseHandles();
            await gc();
            measurements.retained.at(-1).afterRelease = await dump?.();
            console.log(name, 'retained', mode);
            await save();
        }
    } finally {
        await browser.close();
    }
}

await save();
try {
    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
    });
    for (const engine of engines) await measure(engine);
    report.status = 'complete';
} catch (error) {
    report.status = 'failed';
    report.failure = error.stack;
    throw error;
} finally {
    try { await save(); }
    finally { await new Promise(resolve => server.close(resolve)); }
}
