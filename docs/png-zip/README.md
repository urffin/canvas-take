# Streaming a PNG sequence to ZIP

CanvasTake 0.14.0 introduces `writePngZip` in `@grundyjs/canvas-take/zip`.
[Examples](example.ts) · [PNG sequences](../png-sequence/README.md)

## Save a sequence

The application chooses a destination and provides the renderer. The ZIP
module consumes the existing async sequence. It never needs a canvas,
an encoder dependency, an archive-sized Blob or a seekable file.

```ts
import { createPngSequence } from '@grundyjs/canvas-take/png';
import { writePngZip } from '@grundyjs/canvas-take/zip';

const frames = createPngSequence({
    frameCount: 60, fps: 30, signal,
    render({ timestampUs }) {
        drawAt(canvas, timestampUs / 1e6);
        return canvas;
    },
});
const result = await writePngZip(frames, await fileHandle.createWritable(), {
    expectedFrames: 60,
    includeTimeline: true,
    signal,
    onProgress({ phase, framesWritten, bytesWritten }) {
        showProgress(phase, framesWritten, 60, bytesWritten);
    },
});
```

The example writes `frame-000000.png` through `frame-000059.png` and
`timeline.json`. The promise resolves after the stream closes. The result
reports `mimeType: 'application/zip'`, `framesWritten: 60`, total archive
`bytesWritten`, `durationUs: 2000000` and whether ZIP64 was used.
The application chooses the outer filename, for example `animation.zip`.

## Contract

`writePngZip(frames, destination, options?)` accepts an `AsyncIterable<PngFrame>`
and an empty, open, unlocked Web `WritableStream` of bytes. A file handle is
one way to obtain a stream. A custom stream can forward each chunk to an
upload client. One call consumes one sequence and owns one output stream.
No separate `finish()`, `dispose()` or caller-side `close()` is required.

| Option | Default | Meaning |
| --- | --- | --- |
| `prefix` | `frame` | Match `^[A-Za-z0-9_]{1,48}$`. No paths. |
| `digits` | 6 | Integer 1–16. Left-pad the zero-based index to this fixed width. |
| `expectedFrames` | unset | Exact count. Reject early end or extra input. |
| `maxFrames` | unset | Inclusive limit on PNG count, excluding the optional manifest. |
| `maxOutputBytes` | unset | Inclusive limit on the complete ZIP, including metadata and end records. |
| `includeTimeline` | false | Add the timing manifest after the PNGs. |
| `signal` | unset | Cooperative cancellation. Pass the same signal to the PNG source. |
| `onProgress` | unset | Synchronous observer of immutable snapshots. Ignore observer exceptions. |

- Snapshot options once. Require positive safe integers for counts and byte
  limits. Reject an expected count above the frame limit or name capacity
  before pulling input. Reject an invalid option type with `TypeError`, an
  invalid range or prefix with `RangeError`. No silent truncation.
- Require at least one frame. Indices start at zero and advance by one.
  Each entry name is `prefix`, a hyphen, the padded index and `.png`.
  Reject overflow before writing that entry. Never accept caller paths.
- Require fixed positive dimensions, integer microsecond times starting at
  zero, positive durations and contiguous safe end times. Validate these
  even without the manifest. Snapshot frame fields before awaiting I/O.
  Require a nonempty `image/png` Blob and check its eight-byte PNG signature.
  Producers are responsible for valid PNG content and declared dimensions.
  The writer preserves bytes without decoding or re-encoding.
- Use `TypeError` for invalid input shape, `RangeError` for numeric, order,
  count or budget violations and `DataError` for invalid PNG content or MIME.
  An iterator can end normally before the intended last frame. Supply
  `expectedFrames` to detect that case. Verifying completion may take one
  extra pull for the done marker. Never write a surplus frame.

## Timing manifest

With `includeTimeline: true`, store compact UTF-8 JSON with no BOM.
A two-frame example at 30 fps is shown expanded for readability.

```json
{
  "version": 1,
  "width": 640,
  "height": 360,
  "durationUs": 66667,
  "frames": [
    { "index": 0, "name": "frame-000000.png", "timestampUs": 0, "durationUs": 33333 },
    { "index": 1, "name": "frame-000001.png", "timestampUs": 33333, "durationUs": 33334 }
  ]
}
```

Copy the supplied timings exactly. The final end time is the sequence
duration. This also supports custom sources with variable frame durations.
Use the same field order and integer spelling on every serialization pass.

## Forward-only output and memory

1. Acquire a writer. Validate options, check for cancellation and obtain the
   async iterator once. Await one pull at a time.
2. Use ZIP method 0 (STORE) to preserve each PNG byte for byte. Compute CRC-32
   in a first pass over bounded Blob slices. The size is already known.
   Write the complete local header, then read the same Blob again in slices
   of at most 64 KiB. This trades an extra read for known sizes and CRC
   without rewinding the stream or using a data descriptor.
3. Await each `writer.write(chunk)` before sending another. Use independent
   bytes that the writer will never mutate. Release the current frame and
   slices before requesting the next frame. A slow sink slows rendering.
   A sink should resolve a write only when it can accept the next chunk.
4. Keep compact directory fields per entry, including CRC, size and offset.
   Regenerate names from indices. Keep timing fields only for the optional
   manifest. Serialize it incrementally twice for size/CRC and output,
   avoiding a full JSON string. Emit the central directory in order and
   then end records. Close once and release the lock.
5. The writer holds one PNG plus bounded I/O buffers and O(frame count)
   metadata. Set `maxFrames` for long or untrusted inputs. Source, native
   encoder and sink buffering are separate. A destination that collects
   every chunk still consumes archive-sized memory.

Use one disk, no compression, encryption, comment or directory entries.
Use a fixed DOS timestamp of 1980-01-01 00:00:00. Media time belongs in the
manifest. Follow [PKWARE APPNOTE §§4.3–4.5](https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT).
Use classic records when possible. Reserve 0xffff for a 16-bit count and
0xffffffff for 32-bit sizes and offsets. At those thresholds use ZIP64
fields and corresponding end records, including for the optional manifest.
Keep archive counters within the safe integer range and serialize wide fields
without 32-bit truncation. Reject arithmetic overflow before writing.

Before admitting each PNG, check the exact cost of ending the archive after
that frame, including any manifest, directory and ZIP64 transition. Track
cumulative lengths incrementally. Guard every write too. A failing budget
must never result in a successful shorter archive.

## Progress, cancellation and ownership

- Send `writing` once per fully acknowledged PNG. Count the accepted bytes
  of all records. Send `finalizing` once after source exhaustion and count
  validation, before writing the optional manifest and directory. Only a
  resolved result confirms success. No progress after failure or close.
- Follow the [Web Streams writer lifecycle](https://streams.spec.whatwg.org/#ws-default-writer-class).
  If locking fails, reject without touching the source or destination. Once
  locked, even an invalid option or a pre-aborted signal requires cleanup.
- An abort observed before close rejects with `AbortError`. Check before
  and after each pull, slice read, write and progress callback. Stop issuing
  new work. Wait for in-flight work to settle. Cancellation cannot force an
  uncooperative source or sink to finish. Once close starts, its outcome wins.
- On pre-close failure, attempt `return()` once on a live iterator if provided
  and `writer.abort(reason)` once. Attempt both even if one fails. Await
  cleanup and release the writer lock on all paths. Preserve the first failure.
  A failed close rejects without a second close or abort attempt.
- A stream may already have exposed bytes. An errored sink must handle its own
  failed writes and shutdown. Use a staged destination for all-or-nothing
  publication. Never assume that abort retracts accepted bytes. Retry with
  a fresh sequence and a fresh destination.

## Verification in the repository

After `npm run build`, run `tsc -p docs/png-zip/tsconfig.json` for the
public API types and `node --test test/zip.test.mjs` for archive structure,
timing, limits, backpressure, cancellation, cleanup and Blob retention.
The browser suite decodes the extracted images in Chromium and Firefox.

For an independent check, run `node scripts/verify-png-zip.mjs python3`
with a Python 3 executable. It writes a fractional-rate sequence and a
65,535-entry ZIP64 archive in `benchmark-results/zip-check`. Python's
`zipfile` reads each entry and verifies its CRC. The Node tests separately
exercise large sizes and offsets without allocating multi-gigabyte files.
