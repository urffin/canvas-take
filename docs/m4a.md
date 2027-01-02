# Copy M4A narration into an MP4

In CanvasTake 0.15.0 or later, use `importM4aAudio` from `@grundyjs/canvas-take/video/m4a` with the MP4
adapter. The importer reads compressed AAC packets. The exporter interleaves them
with your video without decoding the audio or running the AAC encoder.
No separate Mediabunny installation or AAC Worker is required.

## End a video at the narration boundary

For a script with several scenes, [build a scene timeline](scenes.md)
with `durationUs: audioCopy.durationUs` and `minLastFrameUs: 1000` to
apply the same final-frame rule automatically.

The application supplies a 2D canvas, a drawing function and a file selected
by the user. This example uses a 30 fps grid and adjusts the last interval
to the audio duration. A remainder shorter than one millisecond is merged
into the preceding frame to avoid sub-tick video intervals.

```js
import { importM4aAudio } from '@grundyjs/canvas-take/video/m4a';
import { createOfflineVideoExporter } from '@grundyjs/canvas-take/video';
import { createMp4Muxer } from '@grundyjs/canvas-take/video/mp4';
import { createWebCodecsVideoEncoder } from '@grundyjs/canvas-take/video/webcodecs';

async function renderNarration(file, canvas, drawAt, signal) {
    const audioCopy = await importM4aAudio(file, { signal, maxInputBytes: 64_000_000 });
    const exporter = await createOfflineVideoExporter({
        audioCopy, signal, muxer: createMp4Muxer(),
        video: { encoder: createWebCodecsVideoEncoder(), config: {
            codec: 'avc1.42E028', bitstreamFormat: 'avc',
            width: canvas.width, height: canvas.height, bitrate: 8_000_000
        } }
    });
    try {
        const end = audioCopy.durationUs;
        for (let i = 1, start = 0; start < end; i++) {
            const boundary = Math.round(i * 1_000_000 / 30);
            const next = end - boundary < 1000 ? end : boundary;
            await drawAt(canvas, start / 1_000_000);
            await exporter.addFrame(canvas, { timestampUs: start, durationUs: next - start });
            start = next;
        }
        return (await exporter.finish()).blob;
    } finally {
        exporter.dispose();
    }
}
```

The same `audioCopy` works with [external MP4 output](external-video.md).
Every export gets its own reader. The video end rounded to the nearest audio
sample must equal `audioCopy.presentationSamples`. A longer video fails on
the first interval past the end. A shorter video fails at finish. There is
no implicit trimming, padding, transcoding or fallback to silent video.
For edits, mixing, WebM or changing volume, supply prepared PCM through
[`audio`](offline-video-api.md#prepared-audio-and-synchronization) instead.
Setting both options is an error.

## Supported files and memory

- Pass a Blob (including File), ArrayBuffer or Uint8Array. Read paths or
  fetch URLs in your application. Byte inputs are copied before the first await.
- Supply a regular, nonfragmented file with one unencrypted AAC-LC track,
  44.1 or 48 kHz, mono or stereo, one mp4a configuration, stsz sample sizes,
  and a sample clock at the audio rate. The extension alone does not establish support.
- Packets must be continuous 1024-sample frames. The last interval may be
  shorter. With no edit list, the track starts at sample zero. A single
  unit-rate edit can discard leading encoder delay and trim the final packet.
  For rounding within one movie tick, packet durations take precedence.
  Complex edits and extra tracks are unsupported. The importer checks container
  metadata and timing, without decoding the payload to check for audio corruption.
- Import holds the compressed file and packet metadata in memory. Set
  `maxInputBytes` at import to limit file size before copying. The exporter's
  `maxAudioInputBytes` checks the same file size at export. Neither limits
  total heap usage. Release the imported source when done with all exports.
  AbortSignal cancellation is cooperative. A pending Blob read can finish
  before cancellation is observed.

## Adapter boundary

The public contracts are `AudioCopySource` and `AudioCopyReader` from
`/video`. The reader emits the existing config, packet and end events.
The optional M4A module shares the [bundled Mediabunny implementation](offline-video-adapters.md#distribution-and-sources)
with the MP4 and WebM writers. The [release archive](../README.md#source-maps-and-bundled-sources) contains `dist/video-m4a.js.map`.
