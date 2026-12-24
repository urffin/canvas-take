# GIF encoder selection and integration

The export controller accepts a `GifEncoderFactory`. Codec-specific tuning belongs to the adapter factory, not the controller. This keeps frame scheduling, cancellation and resource ownership independent of palette algorithms or Worker transport.

## Candidates inspected

| Encoder | License | Shipped JavaScript | Worker model | Fit |
| --- | --- | --- | --- | --- |
| [gifenc 1.0.3](https://github.com/mattdesl/gifenc) | MIT | CanvasTake's bundled adapter is 10,478 bytes / 4,539 gzip | No automatic pool; can encode in Workers | Incremental frames, palette controls, no dependencies, fits flat algorithm graphics |
| [gif.js 0.2.0](https://github.com/jnordberg/gif.js) | MIT | 13,451-byte main script + 16,636-byte Worker script, excluding maps | Built-in Worker orchestration with a separately hosted workerScript | Useful full exporter, but overlaps our controller and needs another deployment asset |

Sizes were measured from the installed/published versions on 2026-10-15; they are not comparative speed benchmarks. gifenc's npm unpacked size is 172,516 bytes including sources/maps. gif.js's npm unpacked size is 3,096,699 bytes including its demo media; this is not its browser download cost. The chosen adapter copies gifenc's complete MIT license into `dist/gifenc-LICENSE.txt`.

The supplied adapter uses gifenc for palette generation and encoding. Per-frame palettes may
change quantized colors between frames. The adapter encodes full opaque frames, and file size
depends on the source. The controller's background applies before palette mapping.

## Loading and execution

Measured emitted files in release 0.3.0 (uncompressed / gzip, before Worker/progress additions):

- `dist/index.js`: 8,120 / 2,128 bytes. The video entry remains unchanged.
- `dist/gif.js`: 5,207 / 1,688 bytes. Controller only, no runtime imports.
- `dist/gifenc.js`: 10,478 / 4,539 bytes. Self-contained optional codec adapter.

The adapter is bundled at build time; gifenc, esbuild and the test decoder are development dependencies. Consumers install no additional runtime packages. Bundle-graph tests verify that each entry is standalone. Packed-consumer tests import all three public entries, compile their types and produce GIF bytes after installing the tarball in an isolated project.

The supplied adapter runs on the calling thread. The controller snapshots pixels before its first yield
and composites owned pixels in cooperative chunks, permitting cancellation between preparation tasks.
It cannot interrupt snapshot acquisition or synchronous quantization halfway through a frame. For large
workloads, the caller can run the exporter with OffscreenCanvas in a Worker or supply an async Worker
adapter. The adapter owns its Workers; `dispose()` must terminate them, reject pending calls and release
buffers. A real Node Worker integration test transfers owned pixel copies and independently decodes
the returned result, then verifies Worker termination.

### Ready-made Worker adapter (0.4.0)

The `/gif/worker` entry provides `createGifWorkerEncoder`, with one dedicated module Worker per export.
It transfers owned pixel buffers and runs quantization and encoding there. Unreleased development after
0.6.0 also composites alpha in the same Worker after capability negotiation; older runtime assets use
cooperative preparation on the calling thread. Canvas readback and the immediate owned copy always
stay on the calling thread. The default runtime URL is relative to the adapter. Serve the runtime and
`gifenc.js` together, or configure `workerUrl` when deploying copied/bundled assets. The runtime is
exported at `/gif/worker-runtime` for asset resolution only. Startup, frame and finish requests each
have a configurable 30-second default timeout. Terminal outcomes terminate the Worker and settle
pending calls. See [raw preparation and compatibility](gif-worker-preparation.md).

The controller's optional `onProgress` observer works with every encoder. It reports completed frames and their accumulated rounded duration, finalization, and terminal outcomes. `totalFrames` is an optional display hint, not a frame limit. See the README for event semantics and deployment details. The browser example now uses this adapter; the measurements below describe the synchronous adapter in 0.3.0.

Cooperative composition uses a private approximately 4 ms budget, checked every 16,384 pixels,
with at most 1,048,576 pixels per task. After the initial timer yield, MessageChannel schedules further
chunks; environments without it use timers. Each continuation closes its two ports, and cancellation
clears the pending task and owned snapshot. These are tuning details, not API guarantees. See the
[measured comparison](gif-preparation-benchmark.md). The [design draft](drafts/gif-frame-preparation.md)
describes the negotiated raw-RGBA path now implemented locally. Public adapter `addFrame()` calls
still receive opaque pixels; the raw handoff is private to the supplied controller/Worker adapter.

### Optional Bayer dithering (since 0.10.0)

`createGifencEncoder({ dither: 'bayer-4x4' })` and
`createGifWorkerEncoder({ dither: 'bayer-4x4' })` use the same anchored 4×4 pattern
with the palette selected by `quality` and `maxColors`. Pixels that already match
a palette color retain that color. Omitting `dither` or setting `'none'` keeps the
existing gifenc mapping and the exact default Worker init message.

Deploy `gif-worker-runtime.js` and `gifenc.js` from the same build to use Bayer. If a
Worker cannot confirm Bayer during initialization, the first export operation rejects
before transferring a frame and the adapter terminates the Worker. Raw alpha preparation
is negotiated independently. A Worker that supports Bayer can accept prepared opaque frames.
Synchronous mapping runs for a whole frame. The Worker can be terminated on cancellation
or timeout during mapping.

### Optional shared palette

Use `palette` in `createGifencEncoder` or `createGifWorkerEncoder` to
build one palette from a replayable clip. The default is a per-frame palette.
The adapter reads up to four evenly spaced frames, including the endpoints,
and samples at most 64×64 pixels from each. A separate replay canvas allows
the export loop to reuse its own canvas as usual.

```ts
import { createGifExporter } from '@grundyjs/canvas-take/gif';
import type { GifSampledPaletteOptions } from '@grundyjs/canvas-take/gif/gifenc';
import { createGifWorkerEncoder } from '@grundyjs/canvas-take/gif/worker';

const replayCanvas = new OffscreenCanvas(width, height);
const palette: GifSampledPaletteOptions = {
    mode: 'sampled',
    mapping: 'stable',
    source: {
        frameCount,
        async readFrame(index, signal) {
            signal.throwIfAborted();
            await renderFrame(index, replayCanvas, signal);
            return replayCanvas;
        }
    },
    accentColors: [[242, 245, 249]]
};
const gif = createGifExporter({
    encoder: createGifWorkerEncoder({ maxColors: 64, palette })
});
```

Submit frames and durations to `gif.addFrame` and call `gif.finish()` as
usual. The sample source describes the clip and supplies canvases matching
the first encoded frame. The adapter reads the canvases in sequence using
the export background. Use the provided `AbortSignal` to cancel asynchronous
replay. Sample reads sit outside the Worker request timeout.

`accentColors` reserves exact RGB triples after composition. Unique accent
colors count toward `maxColors`, and the option works with both quality
settings and Bayer. The 64 KiB sample bound covers compact RGBA data.
Readback, full-frame snapshots, codec allocations, and output use separate memory.

### Stable color mapping

Since 0.12.0, both adapters accept `mapping: 'stable'` inside the sampled
palette. Use it when a moving object causes stationary labels or gradients
to flicker. With a fixed palette, identical RGB values after blending at
the same pixel coordinates always map to the same output color. Bayer
still uses the pixel position for its 4×4 pattern. Motion and changes
in the input RGB values can still change the output.

The mapper selects colors using the center of each RGB bucket and caches
the selection for the clip. Its index table takes 64 KiB at high quality
or 8 KiB at fast quality. This can change color error and file size.
Reserve important colors with `accentColors`. Omit `mapping` or use
`'default'` for the previous per-frame selection. This option only
applies to a sampled palette.

For Worker export, deploy the matching `gif-worker-runtime.js` and
`gifenc.js` together. Stable mapping requires both assets from 0.12.0
or a compatible later version. A runtime that cannot confirm the requested mode
rejects with `NotSupportedError` before a sample read or pixel transfer.
The prepared-frame path works with a runtime that confirms the shared
palette. See the trade-offs on representative clips in the
[design and measurements](https://github.com/urffin/canvas-take/blob/master/docs/gif-sampled-palette-design.md).

## Verification

The browser suite also serves the real `examples/gif.html`. It triggers all three limit messages, corrects settings and retries, downloads and independently decodes the 800×450 GIF (121 frames, 8 seconds including the final hold), checks stale preview/download removal after a new failure, and cancels with blank/unlimited fields. These checks run in Chromium and Firefox and wait for observed Workers to close.

GIF limits introduced in 0.5.0 (`maxFramePixels`, `maxFrames`, `maxDurationMs`) are enforced by the controller before pixel readback. Bounds are inclusive, duration uses per-frame 10 ms rounding, and playback repeats do not consume the duration budget. Invalid values fail before encoder creation; an exceeded limit makes the export terminally failed and disposes its encoder. See the English/Russian README for the API and failure semantics. Tests exercise exact bounds, rounded delays, failed progress counters, no readback/submission of rejected frames, listener cleanup, one-time disposal, real Worker termination and a fresh independently decoded export for both adapters. Browser checks cover frame/duration failures and restart in Chromium/Firefox; Node checks additionally cover pixel-limit failure during Worker startup.

Run `npx playwright install chromium firefox` once, then `npm run test:browser`. The browser suite serves built modules with `worker-src 'self'`, observes actual Worker creation/closure, exports through a real canvas and downloads the GIF for independent decoding with gifuct-js. It checks every pixel, dimensions, frame count/durations, repeat count and progress events. An open-ended frame producer keeps the cancellation case active until the test clicks Cancel after observing a completed frame; no machine-speed-dependent delay is used. A second export on the same page must create and close a fresh Worker and produce the expected GIF. CI installs both browsers and retains the HTML report, GIF outputs, and failure screenshots/traces for seven days. These tests exercise direct module loading; the separate Next.js job covers bundler compilation.

`npm run test:next:gif` installs a local tarball in an isolated Next.js
16.3.0 / React 19.2.8 consumer and starts the production build. Chromium and
Firefox exercise the installed package directly and both the bundled and
copied Worker paths in Next.js under `worker-src 'self'`. Each check compares
the synchronous and Worker results, cancels one export, verifies Worker
closure, and independently decodes the retry.

Tests use gifuct-js as an independent parser/LZW decoder, checking full pixel patches, dimensions, frame delays, long final holds, loop extension values, alpha composition and palette limits. Lifecycle tests cover pre-abort, abort/dispose during pending frame/finalization calls, late rejection, codec exceptions, tainted canvas, resize, empty exports, duplicate operations and exactly-once adapter disposal. Releasing references makes buffers eligible for garbage collection; tests do not claim a particular GC schedule.

A real browser export from `examples/gif.html` produced 121 frames at 800×450: 120 × 50 ms plus a 2000 ms final hold, repeat forever. The downloaded GIF was independently decoded again: 8000 ms total, distinct first/final pixels, 931,669 bytes. Encoding took approximately 4.2 seconds on the test machine. This is a synthetic flat-graphics sample, not the future AlgiViz BFS animation; its size does not guarantee the size or rendering time of other scenes.

The integration example `examples/gif-bfs.html` additionally imports the actual BFS generator, graph renderer and timeline from a sibling AlgiViz checkout without modifying it. Its 36 algorithm steps are sampled every 50 ms across 7000 ms, followed by one 2000 ms final frame. Browser output independently decoded to 141 frames, 800×560, 9000 ms and an infinite loop, at 1,597,694 bytes (about 1.60 MB). Encoding took about 5.7 seconds. Visual inspection of decoded initial/middle/final frames confirmed readable labels and distinct state colors. Final distances from A were A=0, B=C=1, D=2, E=3; F and G remained unreachable. This meets the intended 6–10 second, roughly 800 px and under 2–3 MB README target for this graph. The example saves a test copy to `canvastake-test.gif` in the local server's temporary directory.
