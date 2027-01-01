import {test} from 'node:test';
import assert from 'node:assert/strict';
import {ChildProcess, execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {access, mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import ffmpeg from 'ffmpeg-static';
import {build} from 'esbuild';
import {importAudio, createFfmpegAudioDecoder} from '@grundyjs/canvas-take/audio';
import {createExternalVideoExporter} from '@grundyjs/canvas-take/video';
import {fixtures, canvas} from './fixtures/video-external.mjs';

const decoder = createFfmpegAudioDecoder(ffmpeg);
const sample = Uint8Array.of(1, 2, 3);

async function tone(t, ext, codec, rate = 44100, stereo = false) {
    const dir = await mkdtemp(join(tmpdir(), 'canvas-pcm-'));
    t.after(() => rm(dir, {recursive: true, force: true}));
    const path = join(dir, 'source.' + ext);
    const input = stereo ? 'aevalsrc=0.25|-0.5:d=0.5:s=' + rate : 'sine=frequency=440:duration=0.5:sample_rate=' + rate;
    await promisify(execFile)(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', input, '-c:a', codec, path]);
    return readFile(path);
}

for (const [ext, codec] of [['wav','pcm_s16le'], ['mp3','libmp3lame'], ['m4a','aac'],
    ['ogg','libvorbis'], ['ogg','libopus'], ['webm','libopus']]) {
    test('decode and resample ' + ext + ' ' + codec + ' to mono 48 kHz', async t => {
        const input = await tone(t, ext, codec);
        const pcm = await importAudio(new Blob([input]), {decoder});
        assert.equal(pcm.sampleRate, 48000);
        assert.equal(pcm.numberOfChannels, 1);
        assert.equal(pcm.channels[0].length, pcm.presentationSamples);
        assert.equal(pcm.durationUs, Math.round(pcm.presentationSamples * 1e6 / pcm.sampleRate));
        // Vorbis overlap handling is specific to the decoder.
        if (codec === 'libvorbis') assert.ok(Math.abs(pcm.presentationSamples - 24000) < 256);
        else assert.equal(pcm.presentationSamples, 24000);
        const plane = pcm.channels[0];
        assert.ok(plane instanceof Float32Array && plane.every(x => Number.isFinite(x) && Math.abs(x) <= 1));
        const crossings = plane.reduce((n, x, i) => n + (x > 0 && plane[i - 1] <= 0 ? 1 : 0), 0);
        assert.ok(Math.abs(crossings - 220) <= 4, '440 Hz after resampling: ' + crossings);
    });
}

test('stereo PCM retains channel order and fits an exact output limit', async t => {
    const input = await tone(t, 'wav', 'pcm_s16le', 48000, true);
    const maxPcmBytes = 22050 * 2 * 4;
    const pcm = await importAudio(input, {decoder, sampleRate: 44100, maxPcmBytes});
    assert.equal(pcm.presentationSamples, 22050);
    assert.equal(pcm.durationUs, 500000);
    assert.equal(pcm.numberOfChannels, 2);
    assert.ok(Math.abs(pcm.channels[0][5000] - 0.25) < 0.001);
    assert.ok(Math.abs(pcm.channels[1][5000] + 0.5) < 0.001);
    await assert.rejects(importAudio(input, {decoder, sampleRate: 44100, maxPcmBytes: maxPcmBytes - 1}), /maxPcmBytes/);
    await assert.rejects(importAudio(input, {decoder, maxPcmBytes: 64}), /maxPcmBytes/);
});

test('trim AAC padding and supply PCM directly to external export with strict end timing', async t => {
    const file = await tone(t, 'm4a', 'aac', 48000);
    const source = await importAudio(file, {decoder, maxPcmBytes: 24000 * 4});
    assert.equal(source.presentationSamples, 24000);
    const f = fixtures();
    const audio = f.withAudio(1);
    audio.source = source;
    audio.config.sampleRate = source.sampleRate;
    const exporter = createExternalVideoExporter(f.options({audio}));
    try {
        await exporter.ready;
        await exporter.addFrame(canvas(), {timestampUs: 0, durationUs: source.durationUs});
        const result = await exporter.finish();
        assert.equal(result.durationUs, 500000);
        assert.deepEqual(f.stats.blocks.flatMap(b => [...b.channels[0]]), [...source.channels[0]]);
    } finally { exporter.dispose(); await exporter.closed; }
});

test('only the view is copied and decoder output is independent and clipped', async () => {
    const view = Buffer.from([8, 1, 2, 3, 9]).subarray(1, 4);
    const plane = Float32Array.of(1.02, -1.05, 0.25);
    const task = importAudio(view, {maxInputBytes: 3, decoder: async (bytes, {sampleRate}) => {
        await Promise.resolve();
        assert.deepEqual([...new Uint8Array(bytes)], [1,2,3]);
        structuredClone(bytes, {transfer: [bytes]});
        return {sampleRate, channels: [plane]};
    }});
    view.fill(4);
    const result = await task;
    assert.deepEqual([...view], [4,4,4]);
    assert.ok(plane[0] > 1);
    plane.fill(0);
    assert.deepEqual([...result.channels[0]], [1,-1,0.25]);
});

test('invalid inputs and limits reject before reading or decoding', async () => {
    let calls = 0;
    class Probe extends Blob { async arrayBuffer() { calls++; return super.arrayBuffer(); } }
    const input = new Probe([sample]);
    const reject = async (data, options, pattern) => assert.rejects(importAudio(data, {
        decoder: async () => { calls++; }, ...options
    }), pattern);
    await reject(input, {maxInputBytes: 2}, /maxInputBytes/);
    await reject(input, {maxPcmBytes: 0}, /maxPcmBytes/);
    await reject(input, {sampleRate: 8000}, /sampleRate/);
    await reject('path.mp3', {}, TypeError);
    await reject(new Uint8Array(new SharedArrayBuffer(1)), {}, TypeError);
    await reject(new ArrayBuffer(0), {}, RangeError);
    await reject(input, {signal: AbortSignal.abort()}, {name:'AbortError'});
    assert.equal(calls, 0);
});

test('reject invalid decoder output and enforce the budget for custom decoders', async () => {
    const a = Float32Array.of(0);
    const decode = (channels, sampleRate = 48000) => importAudio(sample.buffer, {
        maxPcmBytes: 16, decoder: async () => ({sampleRate, channels})
    });
    await assert.rejects(decode([a], 44100), /sample rate/);
    await assert.rejects(decode([a, a, a]), /mono or stereo/);
    await assert.rejects(decode([new Float32Array()]), /Empty/);
    await assert.rejects(decode([a, Float32Array.of(0, 0)]), /equal-length/);
    await assert.rejects(decode([new Float32Array(new SharedArrayBuffer(4))]), /nonshared/);
    await assert.rejects(decode([Float32Array.of(NaN)]), /Non-finite/);
    await assert.rejects(decode([new Float32Array(5)]), /maxPcmBytes/);
});

test('abort a pending decoder and ignore late failure', async () => {
    const controller = new AbortController();
    const reason = new Error('stop');
    let fail;
    const pending = importAudio(sample, {signal: controller.signal, decoder: (_, options) => {
        assert.equal(options.signal, controller.signal);
        return new Promise((_, reject) => { fail = reject; });
    }});
    controller.abort(reason);
    await assert.rejects(pending, e => e === reason);
    fail(new Error('late'));
});

test('aborting FFmpeg after spawn closes the child and removes the seekable input', async t => {
    const file = await tone(t, 'wav', 'pcm_s16le');
    const controller = new AbortController();
    const reason = new Error('stop FFmpeg');
    const spawn = ChildProcess.prototype.spawn;
    let path, closed = false;
    // Cancel at a real process boundary instead of racing a wall-clock timeout.
    t.mock.method(ChildProcess.prototype, 'spawn', function (options) {
        const result = spawn.call(this, options);
        path = this.spawnargs[this.spawnargs.indexOf('-i') + 1];
        this.once('spawn', () => controller.abort(reason));
        this.once('close', () => { closed = true; });
        return result;
    }, {times: 1});
    await assert.rejects(decoder(new Uint8Array(file).buffer, {
        signal: controller.signal, sampleRate: 48000, maxPcmBytes: 96000
    }), error => error === reason);
    assert.equal(closed, true);
    await assert.rejects(access(path), {code: 'ENOENT'});
});

test('distinguish unavailable FFmpeg from invalid input and allow retry', async t => {
    const missing = createFfmpegAudioDecoder(join(tmpdir(), 'canvastake-no-such-bin', 'ffmpeg'));
    await assert.rejects(importAudio(sample, {decoder: missing}), {name: 'NotSupportedError'});
    await assert.rejects(importAudio(sample, {decoder}), {name: 'EncodingError'});
    const file = await tone(t, 'wav', 'pcm_s16le');
    assert.equal((await importAudio(file, {decoder})).durationUs, 500000);
});

test('browser resolution excludes Node and FFmpeg', async () => {
    const result = await build({stdin: {contents: "export {importAudio, mixAudio} from '@grundyjs/canvas-take/audio'", resolveDir: process.cwd()},
        write: false, platform: 'browser', bundle: true, format: 'esm'});
    assert.match(result.outputFiles[0].text, /OfflineAudioContext/);
    assert.doesNotMatch(result.outputFiles[0].text, /node:|ffmpeg|mediabunny/i);
});
