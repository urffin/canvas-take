import {test, expect} from '@playwright/test';
import {readFile, writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import ffmpeg from 'ffmpeg-static';
import {readAudioLayout, decodeOfflineAudio} from './helpers/offline-audio.mjs';

async function tone(testInfo, ext, codec) {
    const path = testInfo.outputPath('source.' + ext);
    await promisify(execFile)(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
        'sine=frequency=440:duration=0.5:sample_rate=44100', '-c:a', codec, path]);
    return [...await readFile(path)];
}

test('resample WAV to PCM and encode an MP4 ending at the last sample', async ({page}, testInfo) => {
    await page.goto('/');
    const result = await page.evaluate(async data => {
        const {encodeNarration} = await import('/m4a.js');
        return encodeNarration(new File([new Uint8Array(data)], 'source.wav'));
    }, await tone(testInfo, 'wav', 'pcm_s16le'));
    expect(result.samples).toBe(24000);
    if (result.unsupported) {
        expect(testInfo.project.name, result.unsupported).not.toBe('chromium');
        test.skip(true, result.unsupported);
    }
    const path = testInfo.outputPath('result.mp4');
    const bytes = Buffer.from(result.bytes);
    await writeFile(path, bytes);
    const layout = readAudioLayout(bytes);
    expect(layout.presentationSamples).toBe(24000);
    const decoded = await decodeOfflineAudio(path, 1, layout);
    expect(decoded.videoFrames).toHaveLength(10);
    expect(decoded.presentation[0]).toHaveLength(24000);
    expect(decoded.presentation[0].some(v => Math.abs(v) > 0.08)).toBe(true);
});

test('a delayed second track raises the level halfway through the exported AAC audio', async ({page}, testInfo) => {
    await page.goto('/');
    const result = await page.evaluate(async data => {
        const {importAudio, mixAudio} = await import('/dist/audio.js');
        const {encodePcm} = await import('/m4a.js');
        const source = await importAudio(new Uint8Array(data));
        const mixed = mixAudio([{source, gain: 0.25}, {source, gain: 0.5, startUs: 250000}],
            {durationUs: source.durationUs, clipping: 'error'});
        return encodePcm(mixed);
    }, await tone(testInfo, 'wav', 'pcm_s16le'));
    expect(result.samples).toBe(24000);
    if (result.unsupported) {
        expect(testInfo.project.name, result.unsupported).not.toBe('chromium');
        test.skip(true, result.unsupported);
    }
    const path = testInfo.outputPath('mix.mp4');
    const bytes = Buffer.from(result.bytes);
    await writeFile(path, bytes);
    const layout = readAudioLayout(bytes);
    expect(layout.presentationSamples).toBe(24000);
    const {presentation: [pcm], videoFrames} = await decodeOfflineAudio(path, 1, layout);
    expect(videoFrames).toHaveLength(10);
    expect(pcm).toHaveLength(24000);
    const rms = start => Math.sqrt(pcm.subarray(start, start + 4800).reduce((s, v) => s + v * v, 0) / 4800);
    expect(rms(3600)).toBeGreaterThan(0.015);
    expect(rms(15600) / rms(3600)).toBeCloseTo(3, 0);
});

for (const [ext, codec] of [['mp3','libmp3lame'], ['m4a','aac'], ['ogg','libvorbis'], ['webm','libopus']]) {
    test('decode ' + ext + ' from an owned input copy', async ({page}, testInfo) => {
        await page.goto('/');
        const result = await page.evaluate(async data => {
            const {importAudio} = await import('/dist/audio.js');
            const input = new Uint8Array(data);
            let audio;
            try { audio = await importAudio(input.buffer, {sampleRate:44100}); }
            catch (error) {
                // Some browser builds lack AAC. Only allow the native failure if independently reproduced.
                try { await new OfflineAudioContext(1,1,44100).decodeAudioData(new Uint8Array(data).buffer); }
                catch { return {unsupported: error.name}; }
                throw error;
            }
            return {length: input.byteLength, rate: audio.sampleRate, time: audio.durationUs,
                count: audio.channels.length, peak: Math.max(...audio.channels[0])};
        }, await tone(testInfo, ext, codec));
        if (result.unsupported) {
            expect(ext).toBe('m4a');
            test.skip(true, 'Native AAC decoding unavailable');
        }
        expect(result.length).toBeGreaterThan(0);
        expect(result.rate).toBe(44100);
        expect(result.count).toBe(1);
        expect(result.peak).toBeGreaterThan(0.08);
        expect(Math.abs(result.time - 500000)).toBeLessThan(60000);
    });
}
