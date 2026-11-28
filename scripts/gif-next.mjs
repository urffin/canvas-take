import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, firefox } from '@playwright/test';
import { build } from 'esbuild';
import { decompressFrames, parseGIF } from 'gifuct-js';

const assetsPath = '/canvastake-gif';
const workerPath = assetsPath + '/gif-worker-runtime.js';
const assets = { 'gif-worker-runtime.js': 'gif/worker-runtime', 'gifenc.js': 'gif/gifenc' };
const packageFile = (workspace, entry) => createRequire(join(workspace, 'package.json')).resolve('@grundyjs/canvas-take/' + entry);

export async function prepareGifNext(root, workspace) {
    const app = join(workspace, 'app/sampled-gif');
    const deployed = join(workspace, 'public', assetsPath.slice(1));
    await Promise.all([mkdir(app, { recursive: true }), mkdir(deployed, { recursive: true })]);
    await Promise.all([
        ...Object.entries(assets).map(([file, entry]) => copyFile(packageFile(workspace, entry), join(deployed, file))),
        copyFile(join(root, 'test/fixtures/gif-public-browser.mjs'), join(app, 'fixture.mjs'))
    ]);
    await writeFile(join(app, 'client.jsx'), `'use client';
import {useEffect} from 'react';
import {attachGifFixture} from './fixture.mjs';
export default function Client() {
    useEffect(() => attachGifFixture(${JSON.stringify(workerPath)}), []);
    return <p>Sampled GIF client</p>;
}
`);
    await writeFile(join(app, 'page.jsx'), `import {createGifencEncoder} from '@grundyjs/canvas-take/gif/gifenc';
import {createGifWorkerEncoder} from '@grundyjs/canvas-take/gif/worker';
import Client from './client';
export const dynamic = 'force-dynamic';
export default function Page() {
    const palette = {mode:'sampled', source:{frameCount:1, readFrame() { throw new Error('Unexpected replay during SSR'); }}};
    if (typeof createGifencEncoder({palette}) !== 'function' || typeof createGifWorkerEncoder({palette}) !== 'function') {
        throw new Error('Sampled GIF factories cannot be created on the server');
    }
    return <main><h1>Sampled GIF SSR ready</h1><Client /></main>;
}
`);
    await writeFile(join(deployed, 'packed.html'), '<!doctype html><title>Packed sampled GIF</title><script type="module" src="./packed.js"></script>');
    const { metafile } = await build({
        absWorkingDir: workspace, stdin: {
            contents: `import {attachGifFixture} from './fixture.mjs'; attachGifFixture(${JSON.stringify(workerPath)});`,
            resolveDir: app, sourcefile: 'standalone.mjs'
        },
        outfile: join(deployed, 'packed.js'), bundle: true, platform: 'browser', format: 'esm', metafile: true
    });
    const packedEntries = Object.keys(metafile.inputs).filter(path => path.includes('/canvas-take/dist/')).sort();
    assert.deepEqual(packedEntries.map(path => path.split('/').at(-1)), ['gif-worker.js', 'gif.js', 'gifenc.js']);
}

function verifyGif(result) {
    assert.equal(result.originalReason, true);
    assert.deepEqual(result.progress, [['encoding', 1], ['aborted', 1]]);
    assert.deepEqual(result.reads, [0, 1, 2, 0, 1, 2, 0, 1, 2]);
    assert.deepEqual(result.retry, result.expected);
    const bytes = Uint8Array.from(result.retry);
    const gif = parseGIF(bytes.buffer);
    assert.deepEqual([gif.lsd.width, gif.lsd.height], [24, 18]);
    assert.ok(gif.lsd.gct.exists);
    assert.ok(gif.frames.every(frame => !frame.image?.descriptor.lct.exists));
    assert.equal(gif.frames.find(frame => frame.application).application.blocks[1], 3);
    const frames = decompressFrames(gif, true);
    const delays = frames.map(frame => frame.delay);
    assert.deepEqual(delays, [50, 90, 560]);
    for (const { patch } of frames) {
        assert.deepEqual([...patch.subarray(0, 4)], [115, 120, 125, 255]);
        assert.deepEqual([...patch.subarray(4, 8)], [242, 245, 249, 255]);
    }
    assert.notDeepEqual(frames[0].patch, frames[1].patch);
    assert.notDeepEqual(frames[1].patch, frames[2].patch);
    return { bytes, delays };
}

export async function verifyGifNext(root, workspace) {
    const output = join(root, 'benchmark-results/gif-public-next');
    await mkdir(output, { recursive: true });
    const socket = createServer();
    await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve); });
    const port = socket.address().port;
    await new Promise(resolve => socket.close(resolve));
    const origin = `http://127.0.0.1:${port}`;
    const server = spawn(process.execPath, [join(workspace, 'node_modules/next/dist/bin/next'),
        'start', '--hostname', '127.0.0.1', '--port', String(port)], { cwd: workspace, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(server, 'exit');
    let logs = '';
    const append = data => { logs = (logs + data).slice(-16000); };
    server.stdout.on('data', append);
    server.stderr.on('data', append);
    const report = { status: 'running', ssr: false, serverPid: server.pid, cases: [] };
    const save = () => writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`Sampled GIF production Next server PID ${server.pid} at ${origin}`);
    try {
        for (let i = 0; i < 150 && server.exitCode === null; i++) {
            const response = await fetch(origin + '/sampled-gif/', { signal: AbortSignal.timeout(2000) }).catch(() => undefined);
            if (response?.ok && (await response.text()).includes('Sampled GIF SSR ready')) { report.ssr = true; break; }
            await delay(150);
        }
        assert.ok(report.ssr, `Sampled GIF SSR probe failed: ${logs}`);
        for (const [file, entry] of Object.entries(assets)) {
            const response = await fetch(`${origin}${assetsPath}/${file}`);
            assert.equal(response.status, 200);
            assert.match(response.headers.get('content-type'), /javascript/);
            assert.equal(response.headers.get('content-security-policy'), "worker-src 'self'");
            assert.deepEqual(Buffer.from(await response.arrayBuffer()), await readFile(packageFile(workspace, entry)));
        }
        for (const [name, engine] of Object.entries({ chromium, firefox })) {
            report.stage = name + '/launch';
            await save();
            const browser = await engine.launch({ timeout: 90000 });
            try {
                const page = await browser.newPage();
                const workers = [], closed = [], errors = [];
                page.on('worker', worker => { workers.push(worker); worker.on('close', () => closed.push(worker)); });
                page.on('pageerror', error => errors.push(error.message));
                for (const [label, route, mode] of [
                    ['packed', assetsPath + '/packed.html', 'copied'],
                    ['next-bundled', '/sampled-gif/', 'bundled'],
                    ['next-copied', '/sampled-gif/', 'copied']
                ]) {
                    report.stage = name + '/' + label;
                    await save();
                    const initial = workers.length;
                    await page.goto(origin + route, { waitUntil: 'domcontentloaded', timeout: 60000 });
                    await page.waitForFunction(() => typeof window.runSampledGif === 'function', undefined, { timeout: 60000 });
                    const result = await page.evaluate(mode => window.runSampledGif(mode), mode);
                    const { bytes, delays } = verifyGif(result);
                    for (let i = 0; i < 100 && closed.length !== workers.length; i++) await delay(20);
                    assert.equal(workers.length, initial + 2);
                    assert.equal(closed.length, workers.length);
                    const workerPaths = workers.slice(initial).map(worker => new URL(worker.url(), page.url()).pathname);
                    for (const path of workerPaths) {
                        if (mode === 'bundled') assert.ok(path.startsWith('/_next/'), 'Expected a Next-emitted Worker: ' + path);
                        else assert.equal(path, workerPath);
                    }
                    assert.deepEqual(errors, []);
                    report.cases.push({ browser: name, version: browser.version(), label, workerPaths, bytes: bytes.length, delays });
                    await writeFile(join(output, `${name}-${label}.gif`), bytes);
                    console.log(`${report.stage}: sampled palette, cancellation, decoded retry, 2/2 Workers closed`);
                }
            } finally { await browser.close(); }
        }
        delete report.stage;
        report.status = 'passed';
    } catch (error) {
        report.status = 'failed';
        report.error = String(error);
        throw error;
    } finally {
        if (server.exitCode === null && server.signalCode === null) server.kill();
        await exited;
        await save();
        await writeFile(join(output, 'server.log'), logs);
    }
}
