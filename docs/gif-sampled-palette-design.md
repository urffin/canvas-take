# Optional GIF palette from a bounded clip sample

Design proposal based on CanvasTake 0.10.0 and commit `29851ca`, 2026-11-22.

Use one palette for all frames when the caller can replay selected frames from
the clip. At 64 colors, sampling reduced flicker on the measured moving gradient
from 1.740 to 0.090 and size from 326.2 to 256.0 KiB. Per-frame palettes
retained finer local tone. On the scene-cut fixture, reserving accent entries
alone reproduced 77.93% of accent pixels exactly. Assigning their indices by
full RGB raised that to 100%. The blue-channel guard preserved the exact bytes
in all 13 measured cases. It reduced median mapping time by 19.3–29.5% in
the 12 main cases and raised it by 6.9% in the shared-blue stress case.
[Sampling study](gif-sampled-palette-benchmark.md) ·
[Accent study](gif-accent-palette-benchmark.md) ·
[Mapping study](gif-accent-mapping-benchmark.md)

## Public option

The optional `palette` member of `GifencOptions` accepts
`GifSampledPaletteOptions`. `GifWorkerOptions` extends that interface. Both adapters default to
the current per-frame quantizer, writer and Worker messages when `palette`
is omitted or `undefined`. The GIF controller options and the custom encoder
contract stay the same.

```ts
// GifSampledPaletteOptions in the gif/gifenc entry.
interface GifSampledPaletteOptions {
    readonly mode: 'sampled';
    readonly source: {
        readonly frameCount: number;
        readonly readFrame: (
            index: number,
            signal: AbortSignal
        ) => HTMLCanvasElement | OffscreenCanvas | Promise<HTMLCanvasElement | OffscreenCanvas>;
    };
    readonly accentColors?: readonly (readonly [number, number, number])[];
}
```

- `source` is a replayable view of the clip. `frameCount` is a positive safe
  integer. The adapter borrows the result of `readFrame` for immediate readback
  after it is returned and never mutates the canvas. A renderer may reuse its
  sampling canvas between calls. It should keep the encode-loop canvas separate
  from sampling and honor the signal. Indexed sample reads run sequentially.
- The caller still submits frames and durations through `addFrame`. The
  source length controls sample positions. It is independent of the exporter's
  `totalFrames` display hint and frame limits. The caller should supply the
  same clip content for representative colors. The adapter checks sampled
  dimensions against the first encoded frame. It never compares frame bytes
  or requires the export to contain all source frames.
- Both factories validate the descriptor before creating a session or Worker.
  Require the `sampled` mode, a callable reader, and RGB tuples with three
  integer bytes. Snapshot the descriptor's count, reader and accent RGB values
  at factory creation. Invoke the captured reader with its original source
  receiver. Deduplicate accents by full RGB in first-seen order. A unique
  count exceeding `maxColors`, invalid numeric count or out-of-range channel
  throws `RangeError`. Invalid shape, length, mode, reader or channel type
  throws `TypeError`. An empty list behaves like omission.

## Capture, sampling and mapping

1. Begin the pre-pass on the first frame after the controller's existing
   limits, immediate owned snapshot and initial yield. Confirm Worker support
   before reading any sample source. Add an own private, versioned preparation
   capability to sampled sessions only. The controller passes fixed width,
   height and its validated copied background through that capability. Use
   guarded discovery as with raw frame preparation. A third-party encoder
   without the capability still receives the current opaque frame. Bundled
   encoders called directly can start the pre-pass from their first opaque
   `addFrame`; in this path sampled pixels must already be opaque because
   the encoder has no controller background. The same rule applies to a
   decorator that hides the private capability. Reject a sampled alpha value
   in that path to avoid choosing a palette against an implicit background.
2. Choose `k = min(4, frameCount)` indices. For `k = 1`, use index 0.
   Otherwise use `round(i * (frameCount - 1) / (k - 1))` for `i = 0..k-1`,
   with overflow-safe integer arithmetic at the upper safe-integer boundary.
   This includes both endpoints and selects `0, 8, 15, 23` for 24 frames.
   Each sampled frame contributes the pixel at the center of each of at most
   64×64 equally spaced grid cells, ordered by row. For an axis of length
   `n` with `m = min(64, n)` cells, the coordinate for cell `j` is
   `floor((j + 0.5) * n / m)`. Use the same RGBA8 readback as the controller.
   Copy up to 16 grid rows per task, check cancellation between tasks, and
   composite the compact pixels with the shared `blendRange` rounding and
   actual export background. One sampled readback can be live at a time.
   Release it before reading the next source canvas. The compact RGBA payload
   is at most 64 KiB. This bound excludes readback, the first encoded frame's
   snapshot, the caller's canvas, quantizer scratch memory and the GIF output.
   Removing reserved colors can briefly require a second, smaller buffer
   within this same 64 KiB per-buffer bound.
3. Reserve one entry per unique accent. Remove exact matching sample pixels
   by compacting the owned RGBA buffer. If compaction shortened a nonempty
   sample, copy its prefix into an exact-length buffer. gifenc 1.0.3 reads
   the entire backing buffer even when passed a shorter view. Quantize
   the full-span sample with the remaining color budget and the existing
   quality format (RGB565 for high and RGB444 for fast). Drop quantized
   representatives equal to an accent, then append accents in their original order.
   Allow fewer colors than the cap. A remaining budget of one is valid.
   If all sample pixels are accents, the reserved entries suffice. If the
   accents fill the budget, skip sample reads and quantization entirely.
   Keep one stable palette per export. gifenc pads the serialized table to
   its required power-of-two size.
4. With `dither: 'none'`, run stock `applyPalette` on the full composited
   frame, then override the indices of pixels exactly matching an accent.
   Use the measured 256-byte blue-channel filter before the full RGB lookup.
   Skip the correction pass for an empty accent list. An accent must map
   to its reserved index even if a nearby color populated the same RGB565 or
   RGB444 cache bucket first. Leave all other indices from the stock mapper.
   With `dither: 'bayer-4x4'`, reuse the existing Bayer mapper's exact-color
   branch. Unique reserved entries give the same accent guarantee without an
   extra pass. Exactness refers to RGB **after** blending, including a match
   produced by blending. A nearby color can still be quantized to an accent.
5. Write the shared table on the first frame only. Subsequent writes omit the
   local table and reuse the global indices. Frame dimensions, order, rounded
   durations, final hold, disposal and repeat parameters follow the existing
   paths. `addFrame` continues to resolve after the actual frame is encoded.
   Sampling never consumes export limits or produces progress events.

The synchronous adapter runs the same shared codec logic on its calling
thread. The Worker path copies the compact sample on the calling thread and
transfers it once to the existing export Worker. Quantization, full-frame
mapping and encoding run there. The controller and Worker adapter retain
codec-free entry points. The existing Worker runtime loads `gifenc.js`
through the same relative import.

## Worker protocol and deployed assets

Keep the existing init and frame traffic byte-for-byte compatible in the
default mode, including existing Bayer init and acknowledgement. For sampled
mode, extend only that export's init request and reply, and add one request
for the compact sample. Ordinary `frame`, `raw-frame-v1` and `finish` payloads
and replies keep their existing shapes.

```js
// Request and reply fields in addition to the existing init fields.
{ paletteMode: 'sampled-v1', accentColors: [[242, 245, 249]] }
{ activePalette: 'sampled-v1' }
// Following init, using the existing request envelope and ID.
{ id, action: 'palette-sample-v1', value: { data: sampleRgba } }
{ id, paletteReady: 1 }
```

The runtime calls the existing `createGifencEncoder` import. For sampled init,
attach a versioned private request with a `Symbol.for` key to the factory
options inside the runtime. An updated codec returns an encoder with an own
private sample-install method. The runtime confirms the mode only after
checking that method on the actual encoder. This allows a new runtime to
load an old `gifenc.js`, run default exports and reject sampled init cleanly.
Use a sampled-only error code in the existing terminal error envelope for a
codec that lacks the capability. The adapter maps that code, or a successful
init lacking the exact mode confirmation, to `NotSupportedError`. The mode
acknowledgement is independent of the Bayer and raw preparation markers.

The sample request is ordered after init and before any frame. The runtime
accepts it once, validates the accent config and bounded full-span RGBA8
buffer (ordinary `ArrayBuffer`, opaque pixels, length divisible by four),
installs the palette, releases the sample and only then acknowledges. An
empty sample is legal only when the accents fill the cap. The runtime
rejects an early frame or finish, duplicate sample or invalid data as
terminal. The adapter requires the matching sample reply ID and `paletteReady`
value before frame handoff. A failed session cannot send any further transfers.

| Adapter, runtime, codec | Default or existing Bayer mode | Explicit sampled mode |
| --- | --- | --- |
| New adapter with 0.10.0 or older runtime | Existing behavior and raw/prepared fallback, Bayer subject to its own support | Missing mode confirmation or terminal init error before any pixel transfer |
| Older adapter with new runtime and compatible codec | Existing init and replies, including legacy prepared frames and supported Bayer | Older adapters send only their existing modes |
| New adapter and runtime with old `gifenc.js` | Default works. Bayer follows the existing capability check. | Runtime rejects init when the codec cannot install a sample |
| New adapter, runtime and codec | Existing behavior | Palette and raw preparation confirm independently. Either frame route can encode. |
| Custom runtime | Existing protocol | Exact palette acknowledgement required. An absent or unknown raw marker selects prepared frames after the palette is ready. |

## Cancellation, ownership and errors

- Each export has its own sample state, cancel signal for the reader, and
  at most one active pre-pass. A pre-aborted controller creates neither
  encoder nor Worker. During init, readback scheduling or sampling, abort
  and `dispose` stop local work, reject the pending operation and clear any
  first-frame snapshot, sample readback and compact RGBA references. Preserve
  the exporter's existing error identity and single terminal progress event.
  Before any next read, upload or frame write, check the session is active.
- While awaiting `readFrame`, cancellation settles the adapter's own wait
  and detaches its continuations from session data. Late values are discarded
  without readback. Observe late rejections to avoid unhandled promises.
  The callback's own resources remain its responsibility if it ignores
  the signal. Synchronous callback work and canvas readback are non-preemptible.
- Yield before and after synchronous quantization so a pending cancellation
  can stop frame submission after that step. Synchronous quantization, mapping
  and writer calls run to completion on the calling thread. Worker abort
  terminates the owned Worker even during quantization or frame encoding.
  Existing per-request timeouts cover init, the sample upload through its
  acknowledgement, each frame and finish. The caller controls cancellation
  of the local replay callback, which is outside the Worker request timeout.
- `close` is idempotent. On failure, abort or dispose it clears listeners,
  timers, pending requests and palette/sample state, cancels scheduled sampling tasks
  and terminates the Worker once. The receiver owns transferred buffers.
  Release the prepared palette and mapper lookup on success as well. A late
  reply cannot restart work, advance progress or finalize a GIF. Retrying
  creates a new encoder session and, on the Worker path, a new Worker.

## Implementation order

Start with private sampling, palette construction and the synchronous path.
Then add private Worker negotiation and compare both frame routes with the
synchronous result. Validate the public option and publish it only after
the implementation gates pass and the public step is authorized.

## Acceptance checks for implementation

| ID | Verification |
| --- | --- |
| G1 | Freeze `29851ca` built artifacts and compare exact default GIF bytes, init/reply shape, frame handoff and progress with omitted/undefined palette. Exercise 0.10.0 Bayer too. Cover custom encoders and strict proxies. |
| G2 | Validate factory inputs, deduplication order, accidental later mutation, one remaining slot, all slots reserved, all sample pixels reserved, absent accents, single-color samples and no quantizer reads past the compacted prefix. Invalid factory input must avoid Worker creation and source reads. |
| G3 | Check sample indices, grid centers and compact length for 1, 2, 4 and 24 frames, a safe-integer boundary count and dimensions below 64. Track one concurrent readback and cover reused sample canvas, changed live canvas right after `addFrame`, dimension mismatch, tainted canvas and a rejected reader. |
| G4 | Compare complete GIF bytes across sync, Worker raw and Worker prepared for identical inputs. Cover both `quality` settings, both dither modes, limits 2/32/64/128/256, composited accents, exact RGB bucket collisions, same-blue near matches and palette indices 0/255. Compare the archived `high`/undithered opaque fixture with the reference exact mapper when the sampled RGB input and palette order match. |
| G5 | Decode with gifuct-js. Verify one global table, zero local tables, palette capacity and ordering, unchanged rounded frame timing and final hold, repeats, one frame and empty-export failure. Require 100% exact accent pixels and zero variation where that accent is unchanged. Check caller data, controller limits and progress counters. |
| G6 | Exercise the asset matrix with frozen old Worker/adapter/codec fixtures. Test missing and malformed mode/sample acknowledgements, unsupported Bayer+sampled, unknown raw marker with sampled confirmed, a sample before init, a duplicate sample, a frame or finish before sample acknowledgement and invalid sample length/buffer. Ensure unsupported modes fail before any sample read or pixel transfer. The controller may already own the first full-frame snapshot. |
| G7 | Use controlled barriers for pre-abort, pending init, pending source callback, grid copy, quantizer entry, sample handoff, first frame and finish. Exercise abort, dispose, timeout, transport failure and late settlement. Check original reason, one cleanup, cleared listeners/timers, no stale progress or Blob, live Worker closure and byte-identical fresh retry. |
| G8 | Profile repeat exports and retained terminal handles. Track reference release/detachment, actual sample-buffer size, preparation and full encode times, abort latency and peak memory. Include the two adapters, flat text, moving gradient, scene cut, shared-blue stress and a longer replayable clip. Compare against per-frame and the reference exact mapper. Report paired ranges and separate timing from memory profiling. |
| G9 | Exercise native Workers in Chromium and Firefox, including a decoded retry and an independently confirmed prepared-frame fallback. Verify bundle graph and, before exposing the option, declarations, installed tarball, deployed Worker assets, production Next.js and required CI on the release candidate. |

Design review checked the two adapter factories, their shared codec use, the
controller's snapshot and disposal order, and the current Worker handshake.
A local gifenc 1.0.3 and gifuct-js check confirmed a one-entry logical palette
with a padded global table, no local tables, two frame delays and the loop
count for both RGB565 and RGB444. A second check confirmed why a shortened
sample needs a full-span buffer. G1–G9 are implementation gates.

## Synchronous implementation verification

The private `createSampledGifencEncoder` factory is built under `dist/internal`.
The controller discovers its preparation callback only on the first frame,
after taking ownership of the snapshot and before handing pixels to the encoder.
The public GIF option types and package export map remain at 0.10.0.

| Gate | Synchronous result |
| --- | --- |
| G1 | Matches 24 frozen `29851ca` cases byte for byte with omitted and undefined palette, including Bayer, mixed alpha, repeats, and progress order. A strict third-party Proxy still receives the opaque frame through its public methods. |
| G2 | Checks descriptor validation, copied inputs, ordered deduplication, one remaining slot, a fully reserved palette, all-reserved samples, omission, and exact-length compaction with both quantizers. |
| G3 | Checks grid positions and sample indices including the safe-integer boundary. One replay canvas can serve all samples. The largest compact input in the test is 64 KiB. Snapshot mutations, invalid dimensions, tainted canvas, and reader failures are covered. |
| G4 | Matches the SHA-256 of all 12 archived exact GIFs at 32/64/128/256 colors in high quality without dithering. Focused cases cover both quantizers and Bayer, matching and nonmatching RGB with the same blue value, and correction indices 0 and 255. |
| G5 | gifuct-js verifies one global table, zero local tables, exact opaque and composited accents, rounded delays, repeat, final hold and one-frame output. Controller tests cover limits, progress, empty exports and caller pixel ownership. |

Cancellation tests cover disposal between grid chunks and abort during an
uncooperative async read. The pending export rejects with the original abort
reason, and a fresh export produces the expected bytes after a late rejection.
The build and all 51 Node GIF tests passed.
An isolated extraction of the packed artifact also passed public GIF imports,
private subpath rejection and a decoded Bayer export. The full packaged
consumer script stalled during its offline npm install step.

## Worker implementation verification

The private `createSampledGifWorkerEncoder` factory uses the existing Worker
adapter and its module Worker URL. The runtime confirms `sampled-v1` after
checking the codec capability. It installs one compact `palette-sample-v1`
transfer before either frame route. The synchronous encoder and the Worker
runtime share the palette installation, exact RGB correction and GIF writing.

- **Negotiation and transfer.** Tests cover legacy runtime and codec assets,
  unsupported mode and Bayer acknowledgements, unexpected and malformed
  samples, malformed sample acknowledgement, timeout and transfer failure.
  The frozen 5bd3b38 matrix preserved default and Bayer GIF bytes across mixed
  assets. Explicit sampled requests with incompatible assets fail during
  init, before sample readback or pixel transfer.
- **Output.** Across five encoder settings, raw and prepared output matched
  the synchronous GIF byte for byte. Each export transferred one 64 KiB sample
  and one owned buffer per frame. A fully reserved palette transferred an
  empty sample. Native structured clone detached the sender buffers, including
  the empty one. gifuct-js confirmed one global table, the exact accents,
  frame delays and repeat. The caller's buffers stayed intact.
- **Cancellation.** Worker threads loaded the built browser runtime and
  were stopped at init, sample, first raw frame and finish request entry.
  Cancellation preserved the original reason, removed listeners, stopped
  each Worker once and allowed byte-identical fresh exports. Disposing during
  local replay ignored a late canvas before sample handoff.

The build and all 58 Node GIF tests passed. The public declarations and package
export map match 5bd3b38. The Worker adapter bundle stays codec-free. The
runtime still imports the adjacent `gifenc.js`.

## Private browser verification (G9)

The [browser test](../test/browser/gif-sampled.spec.mjs) observes the native
module Worker's messages and transfers. The default runtime advertises raw
version 1 and accepts `raw-frame-v1`. A fixture independently changes the
advertised raw version to 99 while preserving `sampled-v1`. That Worker
acknowledges the same 48 KiB sample and accepts three prepared `frame`
messages. The sync, raw, prepared, and retry GIFs match byte for byte.

The checks stop the Worker at the sample and first raw-frame requests. Each
attempt reports one abort with the original reason and terminates its Worker
once. The repeat export decodes to one global palette, no local tables,
the exact opaque and composited accents, 50/90/560 ms delays, and loop count
3. The legacy runtime still handles an ordinary GIF and rejects sampled
mode before replay or a pixel transfer.

The native scenarios ran on Chromium 156.0.8078.4 and Firefox 157.0.
Both high/undithered and fast/Bayer passed in each engine.
Firefox ran the same page scenario in its headless executable after
Playwright launch and navigation timeouts. The bundle graph confirms that
the Worker adapter and controller stay codec-free, the runtime loads its
adjacent `gifenc.js`, and the private synchronous entry bundles its codec.
The public-candidate declaration, installed-package, deployed Worker,
production Next.js, and CI checks remain part of the public API stage.

## Adapter profiles (G8)

Run `npm run build` and then
`node --expose-gc scripts/benchmark-gif-sampled-adapters.mjs`. Results are
written under `benchmark-results/gif-sampled-adapters/`. The full run used
Node 22.17.0 on Windows 10.0.19045 with an AMD FX-8350. It exercises built
adapters with actual Node Worker threads and structured-clone transfers.
The benchmark Canvas test double replays fixed RGBA pixels. The initial
browser attempt timed out. The following numbers describe the Node study.
The completed browser study appears below.

The 125 timings are five paired rounds across the five clips and five
settings after warmup. All modes use high quality, a 64-color limit, and
no dithering. Timing includes replay and preparation for the sampled
palette, frame processing, and finish. It excludes live fixture painting,
output hashing, and memory profiling. Sampled sync and Worker matched the
original exact RGB mapper's GIF bytes on all five clips. The per-frame
adapters also matched each other.

| Clip | Per-frame sync | Sampled sync | Exact reference | Sampled Worker | Per-frame Worker | Paired Worker vs sampled sync |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Flat text, 16 frames | 237 ms | 498 ms | 512 ms | 575 ms | 355 ms | +15.6% (+14.4% to +22.3%) |
| Moving gradient, 16 frames | 462 ms | 519 ms | 512 ms | 658 ms | 632 ms | +29.9% (+23.9% to +33.4%) |
| Scene cut, 16 frames | 339 ms | 512 ms | 482 ms | 642 ms | 501 ms | +31.4% (+11.7% to +38.2%) |
| Shared-blue stress, 16 frames | 213 ms | 475 ms | 475 ms | 556 ms | 365 ms | +24.4% (+8.4% to +29.7%) |
| Scene cut, 96 frames at 640×360 | 2,802 ms | 2,016 ms | 2,427 ms | 2,034 ms | 2,943 ms | −1.2% (−11.9% to +8.7%) |

The table shows medians. The last column is the median and range of
within-round differences, with a positive value meaning more time. On the
96-frame clip, sampled preparation took 295 ms in sync and 387 ms in the
Worker. Sampled sync took 30.3% less time than per-frame sync (15.3% to
35.0% less), and sampled Worker took 30.9% less than per-frame Worker
(26.5% to 35.5% less). The sampled GIF was 828,320 bytes, compared with
1,094,829 bytes for per-frame. The sampled sync path took 16.3% less time
than the original exact RGB mapper on this clip (4.7% to 24.3% less).

The 75 separately profiled runs measured sampled maxima of process RSS
above a forced-GC baseline. RSS includes the entire Node process and its
Worker threads. It varies with allocator behavior. On the long clip the
sampled peaks were 7.8 MiB for sync (7.0–33.8 MiB) and 23.5 MiB for Worker
(16.6–27.6 MiB). The per-frame medians were 26.4 and 62.4 MiB respectively.
Both sampled adapters allocated one 65,536-byte palette sample. Worker
transfers detached the sample and all sent frame buffers. The sample,
replay and live readbacks, and transferred buffers were unreachable at
the post-GC checkpoints with terminal exporters still held.

At the blocked first replay read, the median time from actual abort
delivery to rejection was 0.28 ms for sync (0.21–0.58 ms) and 0.39 ms for
Worker (0.27–0.55 ms), seven trials each. Both adapters preserved the
reason and ignored the late callback. Timer scheduling before delivery
varied separately.

Each adapter completed six alternating success/abort cycles with all
terminal exporters held. The Node `arrayBuffers` counter increased by
exactly 828,320 bytes per successful export and stayed flat after each
abort. The per-frame and exact-reference controls also showed one GIF's
worth of backing storage when a finished exporter was held. A follow-up
run observed the Blob itself via WeakRef in all five modes. Releasing the
terminal exporters returned the counter to within 1 KiB of its baseline.

### Result Blob lifetime fix

The controller reused a pending cancellation promise across all operations.
Its `Promise.race` reactions kept the fulfilled finish promise and its Blob
reachable from the exporter, including after disposal. The controller now
registers cancellation for each operation and clears its resolver when that
operation settles. A settling frame preserves the resolver for a finish
that has already started.

The regression reproduced all eight unwanted Blob references in Node before
the fix. After the fix, forced GC in Node 22.17.0, Chromium 156.0.8078.4, and
Firefox 157.0 collected all eight while their finished or disposed exporters
remained reachable. The cases cover the per-frame and sampled palettes in
both adapters. The caller-owned control Blob remained available until its
caller reference was released. All four Workers terminated in each engine.

In the repeated 96-frame Node check, finished sampled exporters previously
accounted for 828,320 bytes each in `arrayBuffers`. After the fix, held
exporters recorded zero bytes above baseline after GC. The 96-frame GIF
hashes matched the earlier run for both palette modes.

## Browser measurements (G8, 2026-12-03)

Run `npm run build` and `node scripts/benchmark-gif-sampled-browser.mjs`.
Use `--quick` to check the setup on the long clip. The complete result is
`benchmark-results/gif-sampled-adapters/browser-2026-12-02T23-42-42-943Z.json`.
The run used CanvasTake 0.11.0 at `fa1d314`, Chromium 156.0.8078.4 and
Firefox 157.0 in headless mode, on Windows 10.0.19045 with an AMD FX-8350.

Both browsers used real 2D canvases and dedicated Workers. They replayed the
same RGBA fixtures and adapter settings as the Node study. Each of the 125
timings per browser used a warmed-up case. The five paired rounds alternated
mode order. Timing includes adapter startup, replay and palette preparation,
frame capture and encoding, and finish. The timing metric excludes live
fixture drawing, output hashing, forced GC, and memory profiling. Both
browsers reproduced all ten GIF hashes from the Node run, including the
exact RGB mapper controls.

| Browser | Clip | Per-frame sync | Sampled sync | Exact reference | Sampled Worker | Per-frame Worker | Paired sampled Worker vs sampled sync |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium | Flat text | 113 ms | 205 ms | 221 ms | 146 ms | 106 ms | −27.8% (−30.0% to −18.7%) |
| Chromium | Moving gradient | 442 ms | 303 ms | 327 ms | 270 ms | 485 ms | −12.6% (−17.2% to +27.9%) |
| Chromium | Scene cut | 260 ms | 235 ms | 259 ms | 212 ms | 282 ms | −9.7% (−14.4% to −6.6%) |
| Chromium | Shared-blue stress | 114 ms | 225 ms | 229 ms | 211 ms | 161 ms | −13.2% (−16.8% to +0.5%) |
| Chromium | Scene cut, 96 frames | 2,931 ms | 1,827 ms | 2,139 ms | 1,389 ms | 2,760 ms | −21.1% (−24.1% to −7.8%) |
| Firefox | Flat text | 140 ms | 193 ms | 196 ms | 161 ms | 127 ms | −16.7% (−24.9% to −10.9%) |
| Firefox | Moving gradient | 704 ms | 352 ms | 353 ms | 343 ms | 735 ms | −2.7% (−6.5% to −0.3%) |
| Firefox | Scene cut | 391 ms | 252 ms | 264 ms | 229 ms | 389 ms | −9.3% (−15.5% to −7.1%) |
| Firefox | Shared-blue stress | 143 ms | 207 ms | 206 ms | 185 ms | 141 ms | −10.6% (−18.2% to −5.4%) |
| Firefox | Scene cut, 96 frames | 3,981 ms | 1,729 ms | 1,869 ms | 1,358 ms | 3,719 ms | −21.9% (−22.4% to −15.9%) |

The first four clips contain 16 frames at 320×180. The long clip contains
96 frames at 640×360. The table shows medians and the last column shows
the median paired change with its observed range. On the long clip
sampled sync saved 40.1% in Chromium (37.5–42.6%) and 56.6% in Firefox
(56.0–56.6%) against per-frame sync. Sampled Worker saved 46.3% in Chromium
(43.5–50.9%) and 63.5% in Firefox (61.6–63.7%) against per-frame Worker.
The sampled GIF was 828,320 bytes and the per-frame GIF was 1,094,829
bytes. Both flat text and the shared-blue stress clip took longer with the
sampled palette in the paired medians for both adapters and engines.

Chromium recorded 75 separate process-memory profiles with CDP. The table
shows the median sampled rise in summed private footprint from each
post-GC baseline, across three repeats. The driver requested between one
and 13 dumps per profiled export (median one). These are
sampled peaks on this machine. A short-lived allocation can fall between
dumps. The sampled rise includes browser processes and Worker memory.

| Clip | Per-frame sync | Sampled sync | Exact reference | Sampled Worker | Per-frame Worker |
| --- | ---: | ---: | ---: | ---: | ---: |
| Flat text | 5.3 MiB | 2.2 MiB | 2.2 MiB | 2.5 MiB | 2.1 MiB |
| Moving gradient | 11.2 MiB | 7.3 MiB | 10.4 MiB | 6.3 MiB | 20.5 MiB |
| Scene cut | 3.9 MiB | 7.1 MiB | 8.5 MiB | 2.3 MiB | 1.9 MiB |
| Shared-blue stress | 4.6 MiB | 2.1 MiB | 2.0 MiB | 4.4 MiB | 2.6 MiB |
| Scene cut, 96 frames | 22.5 MiB | 18.7 MiB | 17.4 MiB | 85.2 MiB | 108.2 MiB |

On the long clip the sampled sync range was 16.9–19.0 MiB and the
sampled Worker range was 84.3–88.9 MiB. The backing-storage calibration
detected the 16 MiB control and returned to baseline when it was released.
All memory dumps succeeded. Each sampled case allocated one 65,536-byte
sample. The sampled Worker transferred it once and detached the transfer
buffers.

Both browsers checked six successful and six aborted exports per sampled
adapter while retaining their terminal exporter objects. After GC the
sample, frame readbacks, transfer buffers, and Blob weak references had
cleared. Chromium's backing-storage delta was zero at every held-handle
checkpoint in those cycles. All 188 native Workers closed, counting warmups
and measured lanes.

There were seven cancellation trials per sampled adapter per browser on
the first replay read. The median time from abort delivery to rejection
was 0.145 ms for both adapters in Chromium and 0.20/0.30 ms for sync/Worker
in Firefox. The driver verified the original abort reason, empty output,
and absence of extra progress after a late replay callback.
