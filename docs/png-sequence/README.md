# PNG sequence export

CanvasTake 0.13.0 introduces `/png` and `/timeline`.
See the [typed examples](example.ts) and [browser demo](../../examples/png.html).
Serve the project root over HTTP after running `npm run build` to open the demo.

Use this API when another component needs individual images, for example to
upload each rendered frame, inspect its pixels or write numbered files for a
video editor. For a single animated PNG, use [APNG](../apng-export.md).

## Export two seconds at 30 fps

```ts
import { createPngSequence } from '@grundyjs/canvas-take/png';

const frames = createPngSequence({
    frameCount: 60,
    fps: 30,
    signal,
    async render({ index, timestampUs }) {
        await draw(canvas, index, timestampUs / 1_000_000);
        return canvas;
    },
});

for await (const frame of frames) {
    await save(frame.index, frame.blob, signal);
    showProgress(frame.index + 1, 60);
}
```

The application supplies the canvas, drawing code, save function and signal.
The save function can accept the Blob directly or call `await blob.arrayBuffer()`
for a byte-oriented consumer. It decides where files go and how to name them.
Keep timing alongside the files if a downstream tool requires it. To write
one archive with optional timing metadata, pass a fresh sequence to
[`writePngZip`](../png-zip/README.md).

## Reuse one scene across formats

For several scenes, narration markers or an exact audio endpoint, see
[Scenes and markers](../scenes.md). Use `timeline.source(render)` wherever
this guide takes a `FrameSource`.

The same frame source works with all offline exporters. A renderer receives
the original time in microseconds on every pass, including when a target
stores delays in milliseconds. Use a fresh exporter for each pass.

```ts
import { createFrameTimeline, renderTimeline, type FrameSource } from '@grundyjs/canvas-take/timeline';
import { createPngSequence } from '@grundyjs/canvas-take/png';
import { createGifExporter } from '@grundyjs/canvas-take/gif';
import { createGifencEncoder } from '@grundyjs/canvas-take/gif/gifenc';

const scene: FrameSource = {
    frameCount: 60, fps: 30, signal,
    render({ timestampUs }) {
        drawAt(canvas, timestampUs / 1_000_000);
        return canvas;
    },
};

const timeline = createFrameTimeline(scene);
const middle = timeline.at(30); // timestampUs = 1_000_000
for await (const frame of createPngSequence(scene)) {
    await save(frame.index, frame.blob, signal);
}

const exporter = createGifExporter({ encoder: createGifencEncoder(), signal });
try {
    await renderTimeline(scene, { format: 'gif', exporter });
    const gif = await exporter.finish();
    await saveAnimation(gif);
} finally {
    exporter.dispose();
}
```

`createFrameTimeline({ fps, frameCount })` exposes the total `durationUs` and
zero-based `at(index)`. Each iteration over the timeline begins at frame 0.
It computes times on demand without invoking the renderer or caching frames.

`renderTimeline` calls the supplied renderer and awaits each `addFrame` before
starting the next drawing. It never calls `finish` or `dispose`. Failures
propagate to the caller. Pass the same signal to the source, renderer and
exporter to allow cancellation during work. For an external video exporter,
await its `ready` promise first and follow its normal cleanup protocol.

| Target format | Argument to addFrame after canvas | Per-frame timing |
| --- | --- | --- |
| `mp4`, `webm` | Timing object, including index, timestampUs and durationUs | µs, also for external video exporters |
| `gif` | Integer milliseconds | 10–655350 ms, multiples of 10 |
| `apng` | Integer milliseconds | 1–65535 ms |
| `webp` | Integer milliseconds | 1–16777215 ms |

For each target, round the two absolute frame boundaries in its own time
unit before subtracting them. At 30 fps the first three GIF delays are
30, 40, 30 ms. APNG and WebP use 33, 34, 33 ms. The total is rounded only
to the precision of the chosen format. Rates outside the target's delay
range fail before rendering. For example, a 120 fps scene needs a lower
frame rate for GIF. Existing exporter limits and codec constraints still apply.

## Why a render callback

The consumer decides when it is ready for an image. The iterator can then
request exactly that frame from the application. This removes the need to
coordinate a separate `addFrame()` producer with a queue of pending reads.
Returning the canvas lets a renderer reuse an existing surface, including
an OffscreenCanvas inside a worker. For a live animation that cannot pause
or replay, use [real-time recording](../video-recording.md).

This helper targets fixed-rate, repeatable drawings. For variable durations,
call the individual animation or video exporter's `addFrame` directly.

## One request, one image

1. The synchronous factory validates and snapshots the options. It does no
   drawing or encoding. The iterator is single-use and returns itself from
   `[Symbol.asyncIterator]()`. Create a new instance to replay.
2. Each `next()` requests one drawing in index order. Await the render result,
   check the bitmap dimensions and encode one PNG. Keep the timing values
   independent of any changes to the callback argument. The caller owns the canvas
   and may reuse it for the next drawing. It must keep the bitmap stable
   until the current request settles, including across asynchronous work.
3. Resolve with the original timing, bitmap width and height, and a nonempty
   `image/png` Blob. Preserve transparency. A subsequent redraw cannot change
   an earlier image. Browser PNG encoders may produce different bytes.
4. Release internal references to the image before waiting for another pull.
   Never prefetch or keep an array of previous frames. A concurrent `next()`
   rejects with `InvalidStateError` without disturbing the first request.
   The caller controls memory retained by saved Blobs, pending writes and
   its canvas. Native encoder scratch space is outside this bound.
5. After the last image, release the renderer and other owned references.
   Further pulls resolve with `{ done: true, value: undefined }`. No final
   file or separate `finish()` step is needed.

Progress in the example counts successful writes. Moving the counter before
`save` counts encoded images instead. A slow sink delays the next pull without
changing the media timeline.

## Timing and validation

Use the [offline video](../offline-video-api.md) timing units. For frame
`i = 0 .. frameCount - 1`, compute boundaries independently.

```ts
const boundary = (i: number) => Math.round(i * 1_000_000 / fps);
const timestampUs = boundary(i);
const durationUs = boundary(i + 1) - timestampUs;
```

At 30 fps the first three durations are 33,333, 33,334 and 33,333 µs.
The 60th frame ends at 2,000,000 µs. Fractional rates such as `24000 / 1001`
are supported. The iterator runs as quickly as rendering, encoding and
consumption allow. It never schedules a real-time timer.

- Require a callable `render` and valid options and signal types (`TypeError`).
- Require a positive safe integer `frameCount`, finite `0 < fps <= 1_000_000`
  and, if supplied, a positive safe integer `maxFramePixels`. Reject unsafe
  `frameCount * 1_000_000` or unsafe rounded final boundary. Numeric range
  failures throw `RangeError` at construction. Check each positive duration
  before calling the renderer to guard against precision loss.
- Accept 2D HTMLCanvasElement and OffscreenCanvas sources. Use the bitmap
  size, ignoring CSS. The first frame fixes the dimensions. Reject zero,
  unsafe, changed or over-budget dimensions before encoding (`RangeError`).
  The optional pixel cap applies to each input, with equality allowed.
- Use the native PNG path (`toBlob` or `convertToBlob`). Reject invalid render
  results with `TypeError`, unavailable encoders with `NotSupportedError`,
  and null, empty or incorrectly typed output with `EncodingError`. Propagate
  native errors such as `SecurityError` and the renderer's original error.

## Stopping

| Event | Observable result |
| --- | --- |
| Loop exits via `break`, early return or sink error | Iterator close calls `return()`. Previously delivered images remain valid. The sink owns any partial writes. |
| Explicit `return()` | Idempotent clean close. If a pull is pending, wait for the active operation to settle, discard its result and resolve both calls as done. |
| Signal already aborted or aborted between pulls | The next pull rejects with `AbortError` before drawing. |
| Abort during render or encoding | Check after each await, discard late output and reject the active pull with `AbortError`. The caller can also pass the same signal to its renderer and sink. |
| Render, validation or encoding failure during a pull | Reject that pull once, close the iterator and release owned references. |

The first terminal event wins. Once closed, subsequent pulls are done.
Cancellation is cooperative. Native encoding or a renderer that ignores
the signal can delay settlement. The iterator never cancels a caller's
controller, clears its canvas or retracts a delivered frame.

## Verification

After building, type-check the examples with `tsc -p docs/png-sequence/tsconfig.json`.
The Node tests cover timing, sequential writes, errors and cancellation.
The browser suite decodes the resulting images after redrawing both types
of canvas and exercises cancellation and restart in the demo.
