import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mixAudio} from '@grundyjs/canvas-take/audio';
import {createExternalVideoExporter} from '@grundyjs/canvas-take/video';
import {fixtures, canvas} from './fixtures/video-external.mjs';

const us = (samples, rate = 48000) => Math.round(samples * 1e6 / rate);
const pcm = (...channels) => ({sampleRate: 48000, channels: channels.map(c => Float32Array.from(c))});
const values = mix => mix.channels.map(channel => [...channel]);

test('place trimmed clips independently of input order, add overlaps and pad gaps', () => {
    const source = pcm([1, 0.5, -0.5, 0.25]);
    const tracks = [
        {source, startUs: us(3), offsetUs: us(1), gain: 0.5},
        {source, startUs: us(1), durationUs: us(3)}
    ];
    const mixed = mixAudio(tracks);
    assert.deepEqual(values(mixed), [[0, 1, 0.5, -0.25, -0.25, 0.125]]);
    assert.equal(mixed.presentationSamples, 6);
    assert.equal(mixed.durationUs, 125);
    assert.equal(mixed.numberOfChannels, 1);
    assert.equal(mixed.peak, 1);
    assert.equal(mixed.clippedSamples, 0);
    assert.deepEqual(values(mixAudio(tracks, {durationUs: us(8)})), [[...mixed.channels[0], 0, 0]]);
    assert.deepEqual(values(mixAudio(tracks, {durationUs: us(3)})), [[0, 1, 0.5]]);
    assert.deepEqual(values(mixAudio([tracks[0]], {durationUs: us(2)})), [[0, 0]]);
    assert.deepEqual(values(source), [[1, 0.5, -0.5, 0.25]]);
    source.channels[0].fill(0);
    assert.equal(mixed.channels[0][1], 1);
    assert.ok(Object.isFrozen(mixed) && Object.isFrozen(mixed.channels));
    mixed.channels[0][1] = -1;
    assert.equal(source.channels[0][0], 0);
});

test('stereo preserves channel order, mono duplicates or averages, output can be remixed', () => {
    const tracks = [{source: pcm([0.25, 0.5])}, {source: pcm([-0.5, 0.5], [0.5, -0.5])}];
    const stereo = mixAudio(tracks);
    assert.equal(stereo.numberOfChannels, 2);
    assert.deepEqual(values(stereo), [[-0.25, 1], [0.75, 0]]);
    const mono = mixAudio(tracks, {numberOfChannels: 1});
    assert.deepEqual(values(mono), [[0.25, 0.5]]);
    const expanded = mixAudio([{source: mono}], {numberOfChannels: 2});
    expanded.channels[1][0] = 0;
    assert.deepEqual(values(expanded), [[0.25, 0.5], [0, 0.5]]);
});

test('only clamp the final sum and count each overloaded channel value', () => {
    const source = pcm([1, -1, 0.25], [0, -1, 0]);
    const tracks = [{source}, {source, gain: 0.5}];
    const mixed = mixAudio(tracks);
    assert.deepEqual(values(mixed), [[1, -1, 0.375], [0, -1, 0]]);
    assert.equal(mixed.peak, 1.5);
    assert.equal(mixed.clippedSamples, 3);
    assert.throws(() => mixAudio(tracks, {clipping: 'error'}), /full scale/);
    const cancelled = mixAudio([...tracks, {source: pcm([0, 1]), gain: 2 ** -24},
        {source: pcm([-1, 1, 0])}], {clipping: 'error'});
    assert.deepEqual(values(cancelled), [[0.5, -0.5 + 2 ** -24, 0.375], [-1, -0.5 + 2 ** -24, 0]]);
    assert.equal(cancelled.clippedSamples, 0);
    assert.throws(() => mixAudio([{source, gain: Number.MAX_VALUE}, {source, gain: Number.MAX_VALUE}]), /overflow/);
});

test('linear fades follow the audible ends and overlap multiplicatively', () => {
    const source = pcm(new Float32Array(10).fill(1));
    const track = {source, startUs: us(1), fadeInUs: us(2), fadeOutUs: us(2)};
    assert.deepEqual(values(mixAudio([track], {durationUs: us(7)})), [[0, 0, 0.5, 1, 1, 0.5, 0]]);
    assert.deepEqual(values(mixAudio([{...track, durationUs: us(3)}])), [[0, 0, 0.25, 0]]);
    assert.deepEqual(values(mixAudio([{source, gain: 0, durationUs: us(1)}])), [[0]]);
});

test('finite loops wrap to the source offset, with fades only at the outer ends', () => {
    const track = {source: pcm([-1, 0.5, 1]), offsetUs: us(1), loop: true, fadeInUs: us(1), fadeOutUs: us(2)};
    assert.deepEqual(values(mixAudio([track], {durationUs: us(7)})), [[0, 1, 0.5, 1, 0.5, 0.5, 0]]);
    assert.deepEqual(values(mixAudio([{...track, durationUs: us(6)}], {durationUs: us(7)})),
        [[0, 1, 0.5, 1, 0.25, 0, 0]]);
    assert.deepEqual(values(mixAudio([{...track, loop: false, durationUs: us(5), fadeOutUs: 0}])), [[0, 1]]);
});

test('44.1 kHz looping stays sample accurate across multiple blocks and sparse clips', () => {
    const rate = 44100;
    const source = {...pcm([0.5, 0.25, -0.5, 0.125]), sampleRate: rate};
    const tracks = [8192, 4095, 1, 4096, 4093].map(i => ({source, startUs: us(i, rate)}));
    const mixed = mixAudio([...tracks, {source, loop: true, offsetUs: us(1, rate), startUs: us(2, rate)}],
        {durationUs: 500000, clipping: 'clamp'});
    assert.equal(mixed.sampleRate, rate);
    assert.equal(mixed.presentationSamples, 22050);
    assert.equal(mixed.durationUs, 500000);
    const expected = new Float32Array(22050);
    for (let i = 2; i < expected.length; i++) expected[i] = source.channels[0][1 + (i - 2) % 3];
    for (const pos of [8192, 4095, 1, 4096, 4093]) {
        source.channels[0].forEach((value, i) => {expected[pos + i] += value;});
    }
    assert.deepEqual(mixed.channels[0], expected.map(v => Math.max(-1, Math.min(1, v))));
    assert.equal(mixAudio([{source, startUs: 5000}]).presentationSamples, 221 + 4);
});

test('reject invalid PCM, including values outside the selected clip', () => {
    const source = pcm([0, 0]);
    assert.throws(() => mixAudio([]), /at least one/);
    assert.throws(() => mixAudio([{source: {...source, sampleRate: 8000}}]), /sampleRate/);
    assert.throws(() => mixAudio([{source}, {source: {...source, sampleRate: 44100}}]), /same sampleRate/);
    const a = source.channels[0];
    for (const channels of [[], [a, a, a], [new Float32Array()], [a, Float32Array.of(0)],
        [new Int16Array(2)], [new Float32Array(new SharedArrayBuffer(8))]]) {
        assert.throws(() => mixAudio([{source: {...source, channels}}]), TypeError);
    }
    for (const v of [NaN, Infinity, -Infinity, 1.01, -1.01]) {
        assert.throws(() => mixAudio([{source: pcm([0, v]), gain: 0, durationUs: us(1)}]), /PCM samples/);
    }
    structuredClone(a.buffer, {transfer: [a.buffer]});
    assert.throws(() => mixAudio([{source}]), TypeError);
});

test('validate times, bounded loops, gain and the output budget before allocating', () => {
    const source = pcm([0.5]);
    for (const options of [{numberOfChannels: 3}, {clipping: 'wrap'}, {durationUs: 1},
        {durationUs: 0}, {maxPcmBytes: 0}, {maxPcmBytes: Infinity}]) {
        assert.throws(() => mixAudio([{source}], options));
    }
    for (const track of [{startUs: -1}, {offsetUs: us(1)}, {durationUs: 1}, {fadeInUs: 0.1},
        {fadeOutUs: Infinity}, {loop: 1}, {loop: true}, {gain: -1}, {gain: NaN}, {gain: Infinity}]) {
        assert.throws(() => mixAudio([{source, ...track}]));
    }
    const tracks = [{source, startUs: us(1)}];
    assert.equal(mixAudio(tracks, {numberOfChannels: 2, maxPcmBytes: 16}).presentationSamples, 2);
    assert.throws(() => mixAudio(tracks, {numberOfChannels: 2, maxPcmBytes: 15}), /maxPcmBytes/);
    assert.throws(() => mixAudio([{source, startUs: Number.MAX_SAFE_INTEGER}]), /maxPcmBytes/);
});

test('external export accepts the mixed timeline with exact end timing and snapshots both channels', async () => {
    const source = mixAudio([{source: pcm([0.25, -0.25]), loop: true},
        {source: pcm([0.25], [-0.5]), startUs: us(4095)}], {durationUs: 125000});
    const expected = values(source);
    const f = fixtures(), audio = f.withAudio(1);
    audio.source = source;
    Object.assign(audio.config, {sampleRate: source.sampleRate, numberOfChannels: source.numberOfChannels});
    const exporter = createExternalVideoExporter(f.options({audio}));
    try {
        source.channels[0].fill(0);
        await exporter.ready;
        await exporter.addFrame(canvas(), {timestampUs: 0, durationUs: source.durationUs});
        assert.equal((await exporter.finish()).durationUs, 125000);
        for (const c of [0, 1]) assert.deepEqual(f.stats.blocks.flatMap(b => [...b.channels[c]]), expected[c]);
    } finally { exporter.dispose(); await exporter.closed; }
});
