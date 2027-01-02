import { copyFile, mkdtemp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import ffmpeg from 'ffmpeg-static';
import { verifyMapArchive } from './lib/source-maps.mjs';
import { createHash } from 'node:crypto';
import { verifyPackageDocumentation } from './lib/package-documentation.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npm = process.env.npm_execpath;
if (!npm) throw new Error('Run through npm run test:package');
const workspace = await mkdtemp(join(tmpdir(), 'canvastake-consumer-'));
const run = (args, cwd) => execFileSync(process.execPath, [npm, ...args], {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit']
});
try {
    const [packed] = JSON.parse(run(['pack', '--json', '--pack-destination', workspace], root));
    for (const path of ['dist/audio.js', 'dist/audio.d.ts', 'dist/audio-node.js', 'dist/audio-node.d.ts', 'docs/audio.md',
        'docs/scenes.md', 'examples/scenes.html',
        'dist/zip.js', 'dist/zip.d.ts', 'docs/png-zip/README.md', 'docs/png-zip/example.ts',
        'dist/png.js', 'dist/png.d.ts', 'dist/timeline.js', 'dist/timeline.d.ts',
        'docs/png-sequence/README.md', 'docs/png-sequence/example.ts', 'examples/png.html']) {
        assert.ok(packed.files.some(file => file.path === path), 'Missing packaged file: ' + path);
    }
    assert.equal(packed.filename, packed.filename.split(/[\\/]/).at(-1));
    for (const required of ['dist/index.js', 'dist/index.d.ts', 'dist/gif.js', 'dist/gif.d.ts', 'dist/gifenc.js', 'dist/gifenc.d.ts', 'dist/gifenc-LICENSE.txt', 'dist/gif-worker.js', 'dist/gif-worker.d.ts', 'dist/gif-worker-runtime.js', 'docs/gif-encoder.md', 'README.md', 'CHANGELOG.md', 'LICENSE']) {
        assert.ok(packed.files.some(file => file.path === required), `Missing ${required}`);
    }
    await writeFile(join(workspace, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
    run(['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', join(workspace, packed.filename)], workspace);
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    const installed = JSON.parse(await readFile(join(workspace, 'node_modules/@grundyjs/canvas-take/package.json'), 'utf8'));
    for(const file of ['dist/internal/video-file-node.mjs','dist/internal/video-file-node.d.mts'])assert.ok(packed.files.some(entry=>entry.path===file),'Missing private Node receiver artifact: '+file);
    for(const file of ['dist/internal/video-browser-catalog.js','dist/internal/video-browser-catalog.d.ts'])assert.ok(packed.files.some(entry=>entry.path===file),'Missing private browser receiver artifact: '+file);
    for(const name of ['video-browser-results','video-browser-results-types','video-browser-results-ports','video-browser-results-native'])for(const ext of ['js','d.ts'])assert.ok(packed.files.some(entry=>entry.path==='dist/internal/'+name+'.'+ext),'Missing private managed result artifact: '+name+'.'+ext);
    assert.ok(packed.files.some(file => file.path === 'docs/video-recording.md'), 'Missing video verification documentation');
    for (const file of ['dist/video-m4a.js', 'dist/video-m4a.d.ts', 'docs/m4a.md', 'dist/video.js', 'dist/video.d.ts', 'dist/video-webcodecs.js', 'dist/video-webcodecs.d.ts', 'dist/video-mp4.js', 'dist/video-mp4.d.ts', 'dist/mediabunny-LICENSE.txt', 'docs/offline-video-api.md', 'docs/offline-video-adapters.md']) assert.ok(packed.files.some(entry => entry.path === file), 'Missing offline video package file: ' + file);
    assert.equal(installed.version, pkg.version);
    assert.deepEqual(packed.files.filter(f => f.path.endsWith('.map')), []);
    assert.deepEqual(packed.files.filter(f => f.path.endsWith('.wasm')).map(f => f.path), ['dist/webp-codec.wasm']);
    const installedRoot = join(workspace, 'node_modules/@grundyjs/canvas-take');
    await verifyMapArchive(root, installedRoot, workspace);
    console.log('Packed size:', packed.size, 'bytes;', packed.files.length, 'files');
    for (const path of ['dist/video-browser.js','dist/video-browser.d.ts','dist/video-node.js','dist/video-node.d.ts',
        'dist/internal/video-destination-contract.d.ts','dist/internal/external-video-PROVENANCE.md','docs/external-video.md']) {
        assert.ok(packed.files.some(file => file.path === path), `Missing external video package file: ${path}`);
    }
    assert.equal(installed.exports['./video/node'].node.default, './dist/video-node.js');
    const documentation=await verifyPackageDocumentation(join(workspace,'node_modules/@grundyjs/canvas-take'));
    console.log(`Packed documentation passed: ${documentation.files.length} current documents for ${documentation.version}`);
    assert.equal(installed.exports['./webp'].import, './dist/webp.js');
    for (const file of ['webp.js','webp.d.ts','webp-worker.js','webp-worker.d.ts','webp-worker-runtime.js','webp-codec.js','webp-codec.wasm'])
        assert.ok(packed.files.some(entry => entry.path === 'dist/' + file), 'Missing public WebP file: ' + file);
    const webpManifest = JSON.parse(await readFile(join(workspace, 'node_modules/@grundyjs/canvas-take/dist/webp-notices/manifest.json'), 'utf8'));
    for (const file of webpManifest.files) {
        const path = file.file.startsWith('webp-codec.') ? file.file : 'webp-notices/' + file.file;
        const bytes = await readFile(join(workspace, 'node_modules/@grundyjs/canvas-take/dist', path));
        assert.equal(bytes.length, file.bytes); assert.equal(createHash('sha256').update(bytes).digest('hex'), file.sha256, 'Packed WebP asset/notice mismatch');
    }
    for(const file of ['dist/video-webm.js','dist/video-webm.d.ts','dist/video-opus.js','dist/video-opus.d.ts','docs/offline-webm.md','dist/webm-PROVENANCE.md','dist/webm-sources/matroska-muxer.ts','dist/webm-sources/matroska-muxer.js','dist/webm-sources/webm-muxer-patch.mjs']) assert.ok(packed.files.some(entry=>entry.path===file),'Missing WebM file: '+file);
    for (const file of ['dist/video-aac.js','dist/video-aac.d.ts','dist/video-aac-worker.js','dist/aac-PROVENANCE.md','dist/aac-licenses/MPL-2.0.txt','dist/aac-licenses/COPYING.LGPLv2.1','dist/aac-licenses/bridge.c','docs/offline-aac.md']) assert.ok(packed.files.some(entry=>entry.path===file),'Missing AAC file: '+file);
    await copyFile(join(root, 'test/fixtures/video-public-types.ts'), join(workspace, 'video-public-types.ts'));
    await copyFile(join(workspace, 'node_modules/@grundyjs/canvas-take/docs/png-sequence/example.ts'),
        join(workspace, 'png-example.ts'));
    await copyFile(join(workspace, 'node_modules/@grundyjs/canvas-take/docs/png-zip/example.ts'),
        join(workspace, 'zip-example.ts'));
    await copyFile(join(root, 'docs/png-zip/contract.test.ts'), join(workspace, 'zip-contract.ts'));
    await copyFile(join(root, 'test/fixtures/video-public-node.mjs'), join(workspace, 'video-public-node.mjs'));
    await writeFile(join(workspace, 'consumer.ts'), `
import { createPngSequence, type PngFrame, type PngSequence } from '@grundyjs/canvas-take/png';
import { writePngZip } from '@grundyjs/canvas-take/zip';
import { createFrameTimeline, createSceneTimeline, renderTimeline, type FrameSource, type SceneSpec,
    type SceneFrame, type SceneTime, type TimelineMarker } from '@grundyjs/canvas-take/timeline';
const pixel = { width: 1, height: 1, getContext: () => ({ getImageData: () => ({
    data: new Uint8ClampedArray([0,0,0,255])
}) }), convertToBlob: async () => new Blob(['fixture'], {type: 'image/png'}) } as unknown as OffscreenCanvas;
const scene: FrameSource = { fps: 1000, frameCount: 1, render: () => pixel };
const common: readonly SceneSpec[] = [{ id: 'intro' }];
const cut = createSceneTimeline({ fps: 30, durationUs: 100500, minLastFrameUs: 1000,
    markers: [{ id: 'word', timestampUs: 50000 }],
    scenes: [...common, { id: 'close', startMarker: 'word', markers: [{ id: 'arrow', offsetUs: 10000 }] }] });
const marker: TimelineMarker = cut.marker('arrow');
const preview: SceneTime = cut.sample(marker.timestampUs);
if (preview.scene.id !== 'close' || preview.localTimeUs !== 10000) throw Error('Cue timing');
for (const frame of cut) {
    const time: SceneFrame = frame;
    if (time.scene.id !== cut.sample(time.timestampUs).scene.id) throw Error('Seek mismatch');
}
let lastEnd = 0;
const layout: FrameSource = cut.source(({ scene, progress }) => {
    if (!scene.id || progress < 0 || progress > 1) throw Error('Invalid scene');
    return pixel;
});
for await (const frame of createPngSequence(layout)) lastEnd = frame.timestampUs + frame.durationUs;
if (lastEnd !== cut.durationUs || cut.frameCount !== 3) throw Error('Lost narration endpoint');
const sequence: PngSequence = createPngSequence(scene);
const first = await sequence.next();
if (first.done) throw Error('Missing PNG frame');
const image: PngFrame = first.value;
if (image.durationUs !== createFrameTimeline(scene).durationUs || !(await sequence.next()).done) throw Error('PNG timing');
const fixture = new Blob([new Uint8Array([137,80,78,71,13,10,26,10])], {type:'image/png'});
async function* zipInput() { yield { ...image, blob: fixture }; }
let zipBytes = 0;
const zip = await writePngZip(zipInput(), new WritableStream({ write(b) { zipBytes += b.length; } }));
if (zip.framesWritten !== 1 || zip.bytesWritten !== zipBytes || zipBytes <= fixture.size) throw Error('ZIP output');
function checkImageTargets(gifTarget: import('@grundyjs/canvas-take/gif').GifExporter, apngTarget: ApngExporter, webpTarget: WebpExporter) {
    void renderTimeline(scene, { format: 'gif', exporter: gifTarget });
    void renderTimeline(scene, { format: 'apng', exporter: apngTarget });
    void renderTimeline(scene, { format: 'webp', exporter: webpTarget });
    // @ts-expect-error A millisecond exporter cannot accept video timings.
    void renderTimeline(scene, { format: 'webm', exporter: gifTarget });
}
void checkImageTargets;
import { createApngExporter, type ApngExportOptions, type ApngExporter } from '@grundyjs/canvas-take/apng';
for (const path of ['/internal/webp-controller.js', '/internal/webp-worker.js', '/internal/video-external.js', '/internal/video-external-types.js', '/internal/video-external-mp4.js', '/internal/video-external-webm.js', '/internal/video-external-target.js', '/internal/video-file-node.mjs', '/internal/video-file-node.d.mts', '/internal/video-browser-catalog.js', '/internal/video-browser-catalog.d.ts', '/internal/video-browser-results.js', '/internal/video-browser-results.d.ts', '/internal/video-browser-results-types.js', '/internal/video-browser-results-types.d.ts', '/internal/video-browser-results-ports.js', '/internal/video-browser-results-ports.d.ts', '/internal/video-browser-results-native.js', '/internal/video-browser-results-native.d.ts']) {
    try { await import('@grundyjs/canvas-take' + path); throw new Error('Private implementation unexpectedly exported'); }
    catch (error) { if ((error as {code?:string}).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error; }
}
import { createWebpExporter, type WebpEncoderFactory, type WebpExportOptions, type WebpExporter } from '@grundyjs/canvas-take/webp';
import { createWebpWorkerEncoder, type WebpWorkerOptions } from '@grundyjs/canvas-take/webp/worker';
const webpWorker:WebpWorkerOptions = {lossless:true,quality:100,method:4,timeoutMs:30000,wasmUrl:new URL('./codec.wasm',import.meta.url)};
const webpOptions:WebpExportOptions = {encoder:createWebpWorkerEncoder(webpWorker),plays:1,maxInputBytes:64};
const createWebp:()=>WebpExporter = () => createWebpExporter(webpOptions); void createWebp;
if (!import.meta.resolve('@grundyjs/canvas-take/webp/worker-runtime').endsWith('/webp-worker-runtime.js')) throw Error('Missing WebP runtime');
if (!import.meta.resolve('@grundyjs/canvas-take/webp/codec.wasm').endsWith('/webp-codec.wasm')) throw Error('Missing WebP WASM');
try { createWebpExporter(webpOptions); throw Error('Unexpected browser Worker'); } catch(error) { if (!(error as Error & {cause?:Error}).cause?.message.includes('not supported')) throw error; }
// @ts-expect-error encoder is required
const invalidWebp:WebpExportOptions = {plays:1}; void invalidWebp;
// @ts-expect-error method is a number
const invalidWebpWorker:WebpWorkerOptions = {method:'fast'}; void invalidWebpWorker;
import { createApngWorkerEncoder, type ApngWorkerOptions } from '@grundyjs/canvas-take/apng/worker';
const apngWorkerOptions: ApngWorkerOptions = { timeoutMs:30000 };
const apngOptions: ApngExportOptions = { encoder:createApngWorkerEncoder(apngWorkerOptions),plays:1,maxInputBytes:64 };
const createApng:()=>ApngExporter = () => createApngExporter(apngOptions); void createApng;
if (!import.meta.resolve('@grundyjs/canvas-take/apng/worker-runtime').endsWith('/apng-worker-runtime.js')) throw new Error('Missing public APNG Worker asset');
import { createCanvasRecorder, type RecorderOptions, type RecordingResult } from '@grundyjs/canvas-take';
import { createGifExporter, type GifEncoderFactory } from '@grundyjs/canvas-take/gif';
import { createGifencEncoder, type GifencOptions, type GifSampledPaletteOptions } from '@grundyjs/canvas-take/gif/gifenc';
import { createGifWorkerEncoder, type GifWorkerOptions } from '@grundyjs/canvas-take/gif/worker';
import { createOfflineVideoExporter, type OfflineVideoOptions } from '@grundyjs/canvas-take/video';
import { createWebCodecsVideoEncoder } from '@grundyjs/canvas-take/video/webcodecs';
import { createMp4Muxer } from '@grundyjs/canvas-take/video/mp4';
import { importM4aAudio } from '@grundyjs/canvas-take/video/m4a';
import { importAudio, createFfmpegAudioDecoder, type AudioDecoderAdapter, type ImportedAudio } from '@grundyjs/canvas-take/audio';
import { mixAudio, type AudioMixTrack, type AudioMixOptions, type MixedAudio } from '@grundyjs/canvas-take/audio';
import type { PreparedAudio } from '@grundyjs/canvas-take/video';
async function decodeAudio(input: Uint8Array, decoder: AudioDecoderAdapter = createFfmpegAudioDecoder()): Promise<PreparedAudio> {
    const source: ImportedAudio = await importAudio(input, { decoder, sampleRate: 48000 });
    // @ts-expect-error Only the output rates supported by the video codecs are offered.
    void importAudio(input, { sampleRate: 8000 });
    const track: AudioMixTrack = {source, gain: 0.5, fadeInUs: 10000};
    const options: AudioMixOptions = {durationUs: source.durationUs, clipping: 'error'};
    const mix: MixedAudio = mixAudio([track], options);
    // @ts-expect-error The mixer supports mono and stereo.
    mixAudio([track], {numberOfChannels: 6});
    return mix;
}
void decodeAudio;
async function copyNarration(file: Blob, video: OfflineVideoOptions['video']): Promise<OfflineVideoOptions> {
    return { video, muxer: createMp4Muxer(), audioCopy: await importM4aAudio(file) };
}
void copyNarration;
import { createWebmMuxer } from '@grundyjs/canvas-take/video/webm';
import { createWebCodecsAudioEncoder } from '@grundyjs/canvas-take/video/opus';
import { createAacAudioEncoder, type AacEncoderOptions } from '@grundyjs/canvas-take/video/aac';
const aacOptions: AacEncoderOptions = { timeoutMs:30000, workerUrl:new URL('./aac-worker.js',import.meta.url) };
const aac = createAacAudioEncoder(aacOptions);
if ((await aac.checkSupport({codec:'mp4a.40.2',bitstreamFormat:'aac',sampleRate:48000,numberOfChannels:1,bitrate:128000})).supported) throw new Error('Unexpected browser Worker in Node');
const nativeVideo = createWebCodecsVideoEncoder();
const mp4 = createMp4Muxer();
const webm = createWebmMuxer(), opus = createWebCodecsAudioEncoder();
if (!(await webm.checkSupport({video:{codec:'vp8',bitstreamFormat:'vp8',width:2,height:2,bitrate:10000}})).supported) throw new Error('Invalid WebM provider');
if ((await opus.checkSupport({codec:'opus',bitstreamFormat:'opus',sampleRate:48000,numberOfChannels:1,bitrate:128000})).supported) throw new Error('Unexpected native AudioEncoder in Node');
const avcConfig = { codec: 'avc1.42E01F', bitstreamFormat: 'avc', width: 2, height: 2, bitrate: 1000 };
if ((await nativeVideo.checkSupport(avcConfig)).supported) throw new Error('Unexpected native VideoEncoder in Node consumer');
if (!(await mp4.checkSupport({ video: avcConfig })).supported || mp4.format.mimeType !== 'video/mp4') throw new Error('Invalid packed MP4 provider');
const gifWorkerOptions: GifWorkerOptions = { maxColors: 128, timeoutMs: 30000, dither: 'bayer-4x4' };
const workerFactory: GifEncoderFactory = createGifWorkerEncoder(gifWorkerOptions);
void workerFactory;
const gifencOptions: GifencOptions = { maxColors: 128, quality: 'fast', dither: 'bayer-4x4' };
// @ts-expect-error only built-in dither modes are supported
const invalidGifencOptions: GifencOptions = { dither: 'floyd-steinberg' }; void invalidGifencOptions;
const encoder: GifEncoderFactory = createGifencEncoder(gifencOptions);
const gif = createGifExporter({ encoder, repeat: -1, totalFrames: 1, maxFramePixels: 1, maxFrames: 1, maxDurationMs: 50, onProgress(p) { const count: number = p.framesEncoded; void count; } });
await gif.addFrame({ width: 1, height: 1, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray([255, 0, 0, 255]) }) }) } as unknown as HTMLCanvasElement, 50);
const blob = await gif.finish();
if (blob.type !== 'image/gif' || blob.size < 20) throw new Error('Invalid packed GIF result');
gif.dispose();
const sampledCanvas = { width: 1, height: 1, getContext: () => ({ getImageData: () => ({ data: new Uint8ClampedArray([242, 245, 249, 255]) }) }) } as unknown as HTMLCanvasElement;
let sampledReads = 0;
const palette: GifSampledPaletteOptions = { mode: 'sampled', mapping: 'stable', source: { frameCount: 1, async readFrame(index, signal) {
    if (index !== 0 || !(signal instanceof AbortSignal)) throw new Error('Invalid sampled read');
    sampledReads++;
    return sampledCanvas;
} }, accentColors: [[242, 245, 249]] as const };
const sampledWorkerOptions: GifWorkerOptions = { palette, workerUrl: new URL('/gif-worker-runtime.js', import.meta.url) };
const sampledWorker: GifEncoderFactory = createGifWorkerEncoder(sampledWorkerOptions); void sampledWorker;
const defaultWorker: GifEncoderFactory = createGifWorkerEncoder({ palette: undefined }); void defaultWorker;
const defaultSync: GifEncoderFactory = createGifencEncoder({ palette: undefined }); void defaultSync;
// @ts-expect-error mapping is a closed set
const invalidMapping: GifSampledPaletteOptions = { ...palette, mapping: 'adaptive' }; void invalidMapping;
// @ts-expect-error palette mode is sampled
const invalidPaletteMode: GifencOptions = { palette: { ...palette, mode: 'global' } }; void invalidPaletteMode;
// @ts-expect-error a replay source needs both its count and reader
const incompletePalette: GifWorkerOptions = { palette: { mode: 'sampled', source: { frameCount: 1 } } }; void incompletePalette;
// @ts-expect-error readFrame returns a canvas or a promise of a canvas
const invalidPaletteReader: GifSampledPaletteOptions = { ...palette, source: { frameCount: 1, readFrame: async () => new Blob() } }; void invalidPaletteReader;
// @ts-expect-error accent entries are RGB triples
const invalidPaletteAccent: GifSampledPaletteOptions = { ...palette, accentColors: [[1, 2, 3, 4]] }; void invalidPaletteAccent;
// @ts-expect-error null is not an omitted palette
const nullPalette: GifencOptions = { palette: null }; void nullPalette;
// @ts-expect-error palette belongs to the adapter options
const invalidExporterOptions: Parameters<typeof createGifExporter>[0] = { encoder, palette }; void invalidExporterOptions;
const sampled = createGifExporter({ encoder: createGifencEncoder({ maxColors: 64, palette }) });
await sampled.addFrame(sampledCanvas, 50);
await sampled.addFrame(sampledCanvas, 100);
const sampledBlob = await sampled.finish();
sampled.dispose();
if (sampledReads !== 1 || sampledBlob.type !== 'image/gif' || sampledBlob.size < 24) throw new Error('Invalid packed sampled GIF result');
if (!import.meta.resolve('@grundyjs/canvas-take/gif/worker-runtime').endsWith('/gif-worker-runtime.js')) throw new Error('Missing packed GIF Worker');
try {
    import.meta.resolve('@grundyjs/canvas-take/internal/gif-sampled-encoder.js');
    throw new Error('Private GIF implementation unexpectedly exported');
} catch (error) {
    if ((error as { code?: string }).code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw error;
}
// Contract-only packed consumer: deliberately fake bytes, no real codec/container.
let disposed = 0;
const offlineOptions: OfflineVideoOptions = {
    video: { config: { codec: 'test', bitstreamFormat: 'test', width: 1, height: 1, bitrate: 1000 }, encoder: {
        async checkSupport() { return { supported: true }; },
        create(config, context) { return {
            async encodeFrame(frame) {
                await context.output.write({ type: 'config', track: 'video', config: { codec: config.codec, bitstreamFormat: config.bitstreamFormat, width: 1, height: 1, color: { primaries: 'bt709', transfer: 'srgb', matrix: 'rgb', fullRange: true } } });
                await context.output.write({ type: 'packet', packet: { track: 'video', timestampUs: frame.timestampUs, decodeTimestampUs: frame.timestampUs, durationUs: frame.durationUs, type: 'key', data: new Uint8Array([1]) } });
            },
            async flush() { await context.output.write({ type: 'end', track: 'video' }); },
            dispose() { disposed++; }
        }; }
    } },
    muxer: { format: { mimeType: 'video/x-test', extension: 'test' }, async checkSupport() { return { supported: true }; },
        create() { return { async write() {}, async finalize() { return new Blob(['test'], { type: 'video/x-test' }); }, dispose() { disposed++; } }; } }
};
const offline = await createOfflineVideoExporter(offlineOptions);
await renderTimeline(scene, { format: 'mp4', exporter: offline });
const offlineResult = await offline.finish(); offline.dispose();
if (offlineResult.durationUs !== 1000 || offlineResult.videoFrames !== 1 || disposed !== 2) throw new Error('Invalid offline packed result');
const options: RecorderOptions = { fps: 30, audioTracks: [] as readonly MediaStreamTrack[], mimeType: 'video/mp4;codecs=avc1,mp4a.40.2', maxDurationMs: 30000 };
function record(canvas: HTMLCanvasElement): Promise<RecordingResult> {
    const recorder = createCanvasRecorder(canvas, options);
    const completed: Promise<RecordingResult> = recorder.finished;
    const pause: () => Promise<void> = recorder.pause;
    const resume: () => Promise<void> = recorder.resume;
    void completed; void pause; void resume;
    return recorder.start().then(() => recorder.stop());
}
if (typeof createCanvasRecorder !== 'function') throw new Error('Missing runtime export');
void record;
`);
    await writeFile(join(workspace, 'tsconfig.json'), JSON.stringify({
        compilerOptions: { target: 'ES2022', module: 'NodeNext', strict: true,
            exactOptionalPropertyTypes: true, types: [], outDir: 'output' },
        files: ['consumer.ts','video-public-types.ts','png-example.ts','zip-example.ts','zip-contract.ts']
    }));
    execFileSync(process.execPath, [join(root, 'node_modules/typescript/bin/tsc'), '-p', join(workspace, 'tsconfig.json')], { stdio: 'inherit' });
    execFileSync(process.execPath, [join(workspace, 'output/consumer.js')], { cwd: workspace, stdio: 'inherit' });
    execFileSync(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono',
        '-t', '0.5', '-c:a', 'aac', join(workspace, 'test.m4a')]);
    execFileSync(process.execPath, [join(workspace, 'video-public-node.mjs'), ffmpeg], {cwd: workspace, stdio: 'inherit'});
    console.log(`Packed consumer passed: ${pkg.name}@${pkg.version}`);
} finally {
    const parent = await realpath(tmpdir());
    const target = await realpath(workspace);
    const child = relative(parent, target);
    if (!child || child.startsWith('..') || isAbsolute(child) || dirname(target) !== parent) throw new Error('Unsafe cleanup path');
    await rm(target, { recursive: true, force: true });
}
