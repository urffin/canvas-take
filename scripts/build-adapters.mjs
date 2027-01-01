import { build } from 'esbuild';
import { writeMapNotice } from './lib/source-maps.mjs';
import { copyFile, mkdir, readdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { patchWebmMuxer } from './webm-muxer-patch.mjs';
import {patchExternalMediaSource} from './external-video-containers/media-source-patch.mjs';
import { apngPlugin, copyApngNotices } from './apng-build.mjs';
import { buildPrivateWebp } from './webp-build.mjs';
// Node-only implementation stays outside browser entry graphs.
await mkdir('dist/internal',{recursive:true});
for (const suffix of ['mjs', 'd.mts']) {
    const file = 'internal/audio-ffmpeg.' + suffix;
    await copyFile('src/' + file, 'dist/' + file);
}
await copyFile('src/internal/video-file-node.mjs','dist/internal/video-file-node.mjs');
await copyFile('src/internal/video-file-node.d.mts','dist/internal/video-file-node.d.mts');
await buildPrivateWebp(build);
// Public controller/adapter stay standalone and codec-free. Keep private entries for contract tests.
await build({ entryPoints: ['src/apng.ts', 'src/apng-worker.ts'], outdir: 'dist',
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/apng-worker-runtime.ts'], outdir: 'dist',
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', sourcemap: 'external', minify: true,
    plugins: [await apngPlugin()], banner: { js: '/*! Includes modified UPNG (MIT), Pako 2.1.0 (MIT/Zlib). See apng-PROVENANCE.md and apng-sources/. */' } });
await build({ entryPoints: ['src/internal/apng-controller.ts', 'src/internal/apng-worker.ts'], outdir: 'dist/internal',
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: { 'apng-worker-runtime': 'src/apng-worker-runtime.ts', 'apng-batch': 'src/internal/apng-batch.ts' }, outdir: 'dist/internal',
    bundle: true, format: 'esm', platform: 'browser', target: 'es2022', sourcemap: 'external', minify: true,
    plugins: [await apngPlugin()], banner: { js: '/*! Includes modified UPNG (MIT), Pako 2.1.0 (MIT/Zlib). See apng-PROVENANCE.md and apng-sources/. */' } });
await copyApngNotices();
await copyApngNotices('dist');
// Inline internal preparation helpers; keep the public controller entry standalone and codec-free.
await build({ entryPoints: ['src/audio.ts'], outfile: 'dist/audio.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/zip.ts'], outfile: 'dist/zip.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/video.ts'], outfile: 'dist/video.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/gif.ts'], outfile: 'dist/gif.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/gif-worker.ts'], outfile: 'dist/gif-worker.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/gif-worker-runtime.ts'], outfile: 'dist/gif-worker-runtime.js', bundle: true,
    external: ['./gifenc.js'], format: 'esm', platform: 'browser', target: 'es2022' });
await build({ entryPoints: ['src/gifenc.ts'], outfile: 'dist/gifenc.js', bundle: true,
    format: 'esm', platform: 'browser', target: 'es2022', minify: true,
    banner: { js: '/*! Includes gifenc (MIT). See gifenc-LICENSE.txt. */' } });
await copyFile('node_modules/gifenc/LICENSE.md', 'dist/gifenc-LICENSE.txt');
// Emit lazy dependencies as shared chunks alongside the public muxer entries.
await mkdir('dist/internal',{recursive:true});
for (const [dir, pattern] of [['dist', /^video-container-[A-Z0-9]+\.js(?:\.map)?$/],
    ['dist/internal', /^(?:external-container-[A-Z0-9]+\.js|video-muxer-vendor\.(?:js|d\.ts)|gif-sampled-worker\.(?:js|d\.ts))(?:\.map)?$/]]) {
    for (const name of await readdir(dir)) if (pattern.test(name)) await unlink(resolve(dir, name));
}
await build({
    entryPoints: {'video-mp4': 'src/video-mp4.ts', 'video-webm': 'src/video-webm.ts',
        'video-m4a': 'src/video-m4a.ts',
        'internal/video-external-target': 'src/internal/video-external-target.ts',
        'internal/video-external-mp4': 'src/internal/video-external-mp4.ts',
        'internal/video-external-webm': 'src/internal/video-external-webm.ts'},
    outdir: 'dist', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true,
    sourcemap: 'external', splitting: true, chunkNames: 'video-container-[hash]',
    plugins: [{name: 'pinned-video-container-transforms', setup(builder) {
        function transform(filter, patch) {
            builder.onLoad({filter}, async ({path}) => ({
                contents: patch((await readFile(path, 'utf8')).replaceAll('\r\n', '\n').replace(/^\/\/# sourceMappingURL=.*$/gm, '')),
                loader: 'js', resolveDir: dirname(path)
            }));
        }
        transform(/[\\/]media-source\.js$/, patchExternalMediaSource);
        transform(/[\\/]matroska[\\/]matroska-muxer\.js$/, patchWebmMuxer);
    }}],
    banner: {js: '/*! Includes Mediabunny 1.65.0 (MPL-2.0). See dist/SOURCE-MAPS.md for source and mediabunny-LICENSE.txt for terms. */'}
});
await copyFile('node_modules/mediabunny/LICENSE', 'dist/mediabunny-LICENSE.txt');
await mkdir('dist/internal/external-video-sources',{recursive:true});
await copyFile('scripts/external-video-containers/media-source-patch.mjs','dist/internal/external-video-sources/media-source-patch.mjs');
await copyFile('node_modules/mediabunny/src/media-source.ts','dist/internal/external-video-sources/media-source.ts');
await copyFile('node_modules/mediabunny/dist/modules/src/media-source.js','dist/internal/external-video-sources/media-source.js');
await writeFile('dist/internal/external-video-PROVENANCE.md',`# External container integration

Loaded through the external mode of the public MP4 and WebM adapters. Mediabunny 1.65.0 (MPL-2.0), pinned npm source:
https://registry.npmjs.org/mediabunny/-/mediabunny-1.65.0.tgz

The Blob and external adapters share the same Mediabunny modules. The build applies the WebM
transform documented in ../webm-PROVENANCE.md and a MediaSource transform.
external-video-sources/media-source.ts and .js are pristine upstream sources;
media-source-patch.mjs is the preferred CanvasTake integration source (MIT).
Normalize upstream JS to LF, remove its sourceMappingURL comment and invoke
patchExternalMediaSource(source). It makes close() return the existing closing
Promise and await onTrackClose work so cancellation cannot close the writer early.
The modified module remains MPL-2.0 and is included in the release source maps
listed in dist/SOURCE-MAPS.md. Bundled with esbuild 0.28.2. See ../mediabunny-LICENSE.txt.
`);
await mkdir('dist/webm-sources',{recursive:true});
await copyFile('scripts/webm-muxer-patch.mjs','dist/webm-sources/webm-muxer-patch.mjs');
await copyFile('node_modules/mediabunny/src/matroska/matroska-muxer.ts','dist/webm-sources/matroska-muxer.ts');
await copyFile('node_modules/mediabunny/dist/modules/src/matroska/matroska-muxer.js','dist/webm-sources/matroska-muxer.js');
await writeFile('dist/webm-PROVENANCE.md',`# WebM integration sources

Mediabunny 1.65.0, MPL-2.0: https://github.com/Vanilagy/mediabunny
Pinned npm source distribution: https://registry.npmjs.org/mediabunny/-/mediabunny-1.65.0.tgz

webm-sources/matroska-muxer.ts and .js are pristine upstream sources. The guarded
webm-sources/webm-muxer-patch.mjs transform is CanvasTake's preferred integration
source. It changes the WebM timebase to microseconds, adds final Opus DiscardPadding,
excludes codec delay/padding from presentation duration and limits staging bytes.
Normalize the pristine JS to LF, remove its sourceMappingURL comment and pass it
to patchWebmMuxer(source). The transformed module is bundled with esbuild 0.28.2.
The exact modified module and all other bundled modules are included in
the release archive listed in dist/SOURCE-MAPS.md. See mediabunny-LICENSE.txt.
The CanvasTake transform is MIT; the transformed Mediabunny module remains MPL-2.0.
`);
await build({ entryPoints: ['src/video-aac-worker.ts'], outfile: 'dist/video-aac-worker.js', bundle: true,
    format:'esm',platform:'browser',target:'es2022',minify:true,sourcemap:'external',
    plugins:[{name:'pinned-aac-wasm',setup(build){
        build.onResolve({filter:/^canvastake:aac-wasm$/},()=>({path:'node_modules/@mediabunny/aac-encoder/dist/modules/build/aac.js',namespace:'aac-wasm'}));
        build.onLoad({filter:/.*/,namespace:'aac-wasm'},async ({path})=>{
            const source=await readFile(path,'utf8');
            const marker='Object.defineProperty(exports, "__esModule", { value: true });';
            if (!source.includes(marker)||!source.includes('exports.default = Module;')) throw new Error('Pinned AAC WASM wrapper changed');
            return {contents:source.replace(marker,'').replace('exports.default = Module;','export default Module;'),loader:'js'};
        });
    }}],
    banner:{js:'/*! Includes @mediabunny/aac-encoder 1.65.0 WASM (MPL-2.0; FFmpeg LGPL-2.1-or-later). See aac-licenses, aac-PROVENANCE.md and SOURCE-MAPS.md. */'} });
await mkdir('dist/aac-licenses',{recursive:true});
await copyFile('node_modules/@mediabunny/aac-encoder/LICENSE','dist/aac-licenses/MPL-2.0.txt');
for (const name of await readdir('node_modules/@mediabunny/aac-encoder/licenses/ffmpeg'))
    await copyFile('node_modules/@mediabunny/aac-encoder/licenses/ffmpeg/'+name,'dist/aac-licenses/'+name);
await copyFile('node_modules/@mediabunny/aac-encoder/README.md','dist/aac-PROVENANCE.md');
await copyFile('node_modules/@mediabunny/aac-encoder/src/bridge.c','dist/aac-licenses/bridge.c');

await writeMapNotice();
