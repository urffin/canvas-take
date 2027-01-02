# Scenes and markers

Use `createSceneTimeline` from `@grundyjs/canvas-take/timeline` when an approved
voice track sets the timing. A **scene** spans an interval. A **marker** is
a named instant, such as a spoken word or an arrow appearing on screen.
All times are integer microseconds. The timeline works in Node.js and the browser.

[Try the silent two-layout preview](../examples/scenes.html). From the repository,
run `npm run dev` and open [the example](http://127.0.0.1:3012/canvas-take/examples/scenes.html).
Jump to a marker, change the ending and compare the landscape and portrait views.

## One script, two recordings, four videos

Keep the common scenes and the approved speech timings together. Place actions
that should move with a scene inside its `markers`. Use a separate timeline for
each final audio edit. Reuse that timeline for both layouts.

```js
import { createSceneTimeline, renderTimeline } from '@grundyjs/canvas-take/timeline';
import { importM4aAudio } from '@grundyjs/canvas-take/video/m4a';

const common = [
    { id: 'intro' },
    { id: 'search', startMarker: 'explain', markers: [
        { id: 'showQueue', offsetUs: 300_000 }
    ] }
];
const speech = [
    { id: 'explain', timestampUs: 3_120_000 },
    { id: 'found', timestampUs: 12_845_000 },
    { id: 'closing', timestampUs: 15_410_000 }
];

export async function makeCut(file, endingId) {
    const audioCopy = await importM4aAudio(file);
    const timeline = createSceneTimeline({
        fps: 30, durationUs: audioCopy.durationUs, minLastFrameUs: 1000,
        markers: speech,
        scenes: [...common, { id: endingId, startMarker: 'closing' }]
    });
    return { audioCopy, timeline };
}

const youtube = await makeCut(youtubeFile, 'profile');
const rutube = await makeCut(rutubeFile, 'description');
```

In this example both recordings share the first 15.41 seconds. If the edits
differ earlier, supply the corresponding speech markers for each recording.
Changing `explain` moves `showQueue` with it. The absolute `found` marker stays
on its spoken word. The caller supplies the cue times and the drawing code.

## Preview, seek and export

```js
const { timeline, audioCopy } = youtube;
const point = timeline.sample(Math.round(player.currentTime * 1_000_000));
drawPreview(point.scene.id, point.localTimeUs, point.progress, point.lastMarker);

// Inspect the exact first frame or seek to a marker without drawing earlier frames.
const first = timeline.at(0);
const cue = timeline.marker('showQueue');
const cueState = timeline.sample(cue.timestampUs);

// Use a fresh exporter for each layout, configured with the same audioCopy.
for (const canvas of [landscape, portrait]) {
    const source = timeline.source(frame => {
        drawScene(canvas, frame.scene.id, frame.localTimeUs, frame.progress, frame.lastMarker);
        drawCredits(canvas);
        return canvas;
    });
    const exporter = await makeMp4Exporter(canvas, audioCopy);
    try {
        await renderTimeline(source, {format: 'mp4', exporter});
        await saveVideo(canvas, (await exporter.finish()).blob);
    } finally {
        exporter.dispose();
    }
}
```

Here `player`, the canvases, drawing, exporter setup and saving belong to the
application. See [MP4 setup with unchanged AAC](m4a.md). The same source works
with [PNG sequences and the other offline exporters](png-sequence/README.md).
Pass a signal as the second argument to `timeline.source(render, signal)` to
cancel a render. If an application already has a frame loop, iterate over
`timeline` directly or call `timeline.at(index)`. Each pass is independent.

## Timing rules

- The first scene starts at zero. Each later scene starts at its `startUs`,
  its `startMarker` (an absolute marker ID), or the end of the preceding
  scene with an explicit `durationUs`. Choose one of `startUs` and `startMarker`.
  A scene ends at the next start. The last scene ends at the timeline duration.
  Alternatively provide durations for every scene to compute the total.
  Gaps, overlaps, inconsistent boundaries and zero-length scenes throw.
- Scene IDs and marker IDs must be nonempty and unique within each group.
  `timeline.scene(id)` returns `startUs`, `endUs` and `durationUs` along with the ID.
  `timeline.marker(id)` returns both `timestampUs` and the owning `sceneId`
  and `offsetUs`. Unknown IDs throw. The timeline snapshots its inputs.
- Scenes include their start and exclude their end. A marker on a cut belongs
  to the incoming scene. Local offsets must be inside their scene. Absolute
  markers must be before the timeline end. The sorted `timeline.markers`
  preserves ties in input order, absolute markers first.
- `sample(timestampUs)` is independent of playback history. It returns the
  scene, global and local times, `progress` (elapsed fraction of the scene)
  and `lastMarker` (the latest marker in this scene, or undefined). At the
  exact timeline end it returns the last scene at progress 1. Clamp player
  time to the timeline bounds if the media player rounds the duration.
- `markersBetween(startUs, endUs)` includes the start and excludes the end.
  Use adjacent intervals to collect simultaneous or sub-frame cues exactly
  once. For example, inspect the interval from `frame.timestampUs` to
  `frame.timestampUs + frame.durationUs`. Sampling a frame always uses its
  start. A visual change between frames appears at the next frame start.
  A scene shorter than a frame can have no frame start of its own.
- Frame times are rounded from the absolute frame index. The last interval
  ends at the exact requested time. With `minLastFrameUs: 1000`, a remainder
  shorter than 1 ms extends the preceding frame. The default is 1 µs. The
  minimum must fit within a frame and the entire timeline. GIF, APNG and
  WebP round to their own units and reject an unrepresentable final delay
  before drawing. Container and codec timing limits still apply.

## Add a cue to a PCM mix

When editing the audio, use [prepared PCM](audio.md#mix-pcm-tracks) for the
voice and sound effect at the same sample rate. Build the timeline using
`voice.durationUs` and supply the mix as `audio.source`. For an unchanged
M4A recording use `audioCopy` alone.

```js
import { mixAudio } from '@grundyjs/canvas-take/audio';

const source = mixAudio([
    { source: voice },
    { source: effect, startUs: timeline.marker('found').timestampUs, gain: 0.2 }
], { durationUs: timeline.durationUs });
```
