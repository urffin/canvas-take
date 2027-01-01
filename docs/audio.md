# Import audio as PCM

`importAudio` from `@grundyjs/canvas-take/audio` decodes a complete file and resamples it
for [offline video](offline-video-api.md#prepared-audio-and-synchronization). Pass a
`Blob` (including a browser `File`), `ArrayBuffer` or `Uint8Array` (including a Node
`Buffer`). The result implements `PreparedAudio` and works as `audio.source` with
both `createOfflineVideoExporter` and `createExternalVideoExporter`.

Use [M4A copy](m4a.md) instead when the track is already compatible AAC-LC and you
want to preserve its encoded packets in an MP4. PCM import decodes the sound and
allows processing it before the video exporter encodes it again.

## Use a browser file in an MP4

```js
import { importAudio } from '@grundyjs/canvas-take/audio';
import { createOfflineVideoExporter } from '@grundyjs/canvas-take/video';
import { createMp4Muxer } from '@grundyjs/canvas-take/video/mp4';
import { createWebCodecsVideoEncoder } from '@grundyjs/canvas-take/video/webcodecs';
import { createAacAudioEncoder } from '@grundyjs/canvas-take/video/aac';

export async function narrateStill(file, canvas, signal) {
    const source = await importAudio(file, { sampleRate: 48000, signal });
    const exporter = await createOfflineVideoExporter({
        signal,
        video: { encoder: createWebCodecsVideoEncoder(), config: {
            codec: 'avc1.42E01F', bitstreamFormat: 'avc',
            width: canvas.width, height: canvas.height, bitrate: 2_000_000
        } },
        audio: {
            source, endPolicy: 'error', encoder: createAacAudioEncoder(),
            config: { codec: 'mp4a.40.2', bitstreamFormat: 'aac', bitrate: 128000,
                sampleRate: source.sampleRate, numberOfChannels: source.numberOfChannels }
        },
        muxer: createMp4Muxer()
    });
    try {
        await exporter.addFrame(canvas, { timestampUs: 0, durationUs: source.durationUs });
        return (await exporter.finish()).blob;
    } finally { exporter.dispose(); }
}
```

For animation, end the final frame at `source.durationUs` when using `endPolicy: 'error'`.
Use `'trim-or-pad'` if the video sets the duration. WebM with Opus needs 48000 Hz.
MP4 with AAC accepts 44100 or 48000 Hz.

## Decode in Node.js

The Node entry runs an external FFmpeg executable. Install FFmpeg on the host
and put it on `PATH`, or supply a trusted executable path. The npm package
does not include an FFmpeg executable or require a runtime npm dependency.

```js
import { readFile } from 'node:fs/promises';
import { importAudio, createFfmpegAudioDecoder } from '@grundyjs/canvas-take/audio';

const bytes = await readFile('voice.mp3');
const source = await importAudio(bytes); // Uses ffmpeg from PATH.
const other = await importAudio(bytes, {
    decoder: createFfmpegAudioDecoder('/opt/homebrew/bin/ffmpeg'),
    sampleRate: 44100
});
```

The Node adapter writes a private temporary input file so the decoder can seek
to the index of an M4A file. It selects the first audio stream and reads PCM from
a pipe. It removes its temporary directory after the process closes. The adapter
limits input protocols to local files and restricts demuxers. Treat FFmpeg as
a native program and isolate it appropriately for untrusted uploads.

## Formats and timing

Use single-track mono or stereo audio. Tested combinations include PCM WAV, MP3,
M4A with AAC, Ogg with Vorbis or Opus, and WebM with Opus. Browser decoding uses
`OfflineAudioContext.decodeAudioData` without playback. Actual codec availability
depends on the browser and OS or the selected FFmpeg build. A browser without
native AAC support needs a custom decoder for M4A. For multitrack files, browser
track selection depends on the native decoder.

`channels` holds one independent, editable `Float32Array` per channel. All planes
have `presentationSamples` elements. The importer rejects non-finite samples and
clips overshoots to [-1, 1]. `durationUs` is the rounded length of the returned
PCM in microseconds. Decoder handling of codec delay, padding and resampling can
change the sample count across platforms. The FFmpeg adapter checks the end of
simple single-edit AAC tracks to remove last-frame padding on older builds.
No silence is added to match a file's nominal duration.

## Options and limits

- `sampleRate` defaults to 48000. The other supported output rate is 44100.
- `maxInputBytes` defaults to 64 MiB. The importer checks it before copying or
  reading input. Typed array views contribute only their own byte range.
- `maxPcmBytes` defaults to 256 MiB for all returned channels combined.
  FFmpeg output is bounded during decoding with extra space for framing.
  Web Audio allocates its decoded buffer before the limit can be checked.
  Both limits are positive safe integers. Total peak memory also includes input,
  decoder buffers, copies and any later snapshots made by the video exporter.
- `signal` aborts the import with the caller's reason. Node terminates its child
  process. Native browser decoding may finish in the background. A cancelled
  import never returns partial PCM.
- `decoder` accepts an `AudioDecoderAdapter`. It receives an owned ArrayBuffer
  and `{sampleRate, maxPcmBytes, signal}`. Resolve with `{sampleRate, channels}`
  at the requested rate. The adapter handles resampling and resource cleanup.
  The importer validates and copies its result. No codec-specific type is required.

Invalid inputs or mismatched output use TypeError or RangeError. Missing native
decoders and unsupported channel layouts use NotSupportedError. Invalid encoded
data can produce EncodingError. The original bytes remain usable after import.
