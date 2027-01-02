import test from 'node:test';
import assert from 'node:assert/strict';
import {createSceneTimeline, createFrameTimeline, renderTimeline} from '@grundyjs/canvas-take/timeline';
import {createPngSequence} from '@grundyjs/canvas-take/png';
import {mixAudio} from '@grundyjs/canvas-take/audio';
import {createExternalVideoExporter} from '@grundyjs/canvas-take/video';
import {fixtures, canvas} from './fixtures/video-external.mjs';

const common = [
    {id: 'intro'},
    {id: 'walk', startMarker: 'begin', markers: [{id: 'turn', offsetUs: 175_000}]}
];
const markers = [{id: 'ending', timestampUs: 78_435_000}, {id: 'begin', timestampUs: 3_123_456}];
function episode(id, durationUs) {
    return createSceneTimeline({fps: 30, durationUs, markers,
        scenes: [...common, {id, startMarker: 'ending', markers: [{id: 'link', offsetUs: 500_000}]}]});
}

test('one common script, two narration lengths and two independent layouts per ending', async () => {
    const a = episode('profile', 87_015_000), b = episode('description', 84_028_000);
    assert.deepEqual(a.scenes.slice(0, 2), b.scenes.slice(0, 2));
    assert.equal(a.scene('profile').durationUs, 8_580_000);
    assert.equal(b.scene('description').durationUs, 5_593_000);
    assert.deepEqual(a.sample(78_434_999), b.sample(78_434_999));
    assert.equal(a.sample(78_435_000).scene.id, 'profile');
    assert.equal(b.sample(78_435_000).scene.id, 'description');
    assert.equal(a.marker('link').timestampUs, 78_935_000);
    assert.equal(a.marker('link').sceneId, 'profile');
    assert.equal(b.marker('link').sceneId, 'description');
    assert.equal(a.marker('turn').timestampUs, 3_298_456);
    for (const cut of [a, b]) {
        const expected = [...cut];
        for (const layout of ['wide', 'tall']) {
            const surface = {layout};
            const source = cut.source(async frame => {
                assert.deepEqual(frame, expected[frame.index]);
                frame.index = -1;
                return surface;
            });
            let end = 0, count = 0;
            await renderTimeline(source, {format:'mp4', exporter:{async addFrame(image, time) {
                assert.equal(image.layout, layout);
                assert.equal(time.index, count++);
                assert.equal(time.timestampUs, end);
                end += time.durationUs;
            }}});
            assert.equal(end, cut.durationUs);
            assert.equal(count, cut.frameCount);
        }
    }
});

test('seek across half-open scene boundaries, simultaneous cues and the paused end', () => {
    const cut = createSceneTimeline({fps: 25, durationUs: 200_000, scenes: [
        {id:'a', durationUs: 100_000}, {id:'b', markers:[{id:'move', offsetUs:5000}]}
    ], markers: [{id:'word', timestampUs:105_000}, {id:'intro', timestampUs:0}]});
    assert.equal(cut.sample(200_000).progress, 1);
    assert.equal(cut.sample(200_000).localTimeUs, 100_000);
    assert.equal(cut.sample(99_999).lastMarker.id, 'intro');
    assert.equal(cut.sample(100_000).scene.id, 'b');
    assert.equal(cut.sample(100_000).progress, 0);
    assert.equal(cut.sample(100_000).lastMarker, undefined);
    assert.equal(cut.sample(105_000).lastMarker.id, 'move');
    assert.equal(cut.at(2).scene.id, 'a');
    assert.equal(cut.at(3).localTimeUs, 20_000);
    assert.equal(cut.at(3).progress, 0.2);
    assert.deepEqual(cut.markersBetween(0, 105_000).map(m => m.id), ['intro']);
    assert.deepEqual(cut.markersBetween(105_000, 105_001).map(m => m.id), ['word', 'move']);
    assert.deepEqual(cut.markersBetween(105_000, 105_000), []);
    assert.deepEqual([...cut].flatMap(f => cut.markersBetween(f.timestampUs, f.timestampUs + f.durationUs)), cut.markers);
    assert.equal(cut.sample(0).lastMarker.id, 'intro');
});

test('moving an absolute narration marker shifts relative actions while preserving the original cut', () => {
    const inputs = {fps: 30, durationUs: 1_000_000, scenes: structuredClone(common),
        markers:[{id:'begin', timestampUs:125_000}, {id:'fixed', timestampUs:700_000}]};
    const early = createSceneTimeline(inputs);
    inputs.markers[0].timestampUs += 250_000;
    const late = createSceneTimeline(inputs);
    inputs.scenes[1].markers[0].offsetUs = 0;
    inputs.scenes.length = 0;
    assert.equal(early.marker('turn').timestampUs, 300_000);
    assert.equal(late.marker('turn').timestampUs, 550_000);
    assert.equal(early.marker('fixed').timestampUs, late.marker('fixed').timestampUs);
    assert.equal(early.sample(310_000).scene.id, 'walk');
    assert.equal(late.sample(310_000).scene.id, 'intro');
    for (const obj of [late, late.scenes, late.markers, late.scene('walk'), late.marker('turn')]) {
        assert.ok(Object.isFrozen(obj));
    }
    const cue = {sampleRate:48000, channels:[Float32Array.of(1)]};
    const mix = mixAudio([{source:cue, startUs: late.marker('turn').timestampUs}], {durationUs:late.durationUs});
    assert.equal(mix.channels[0].indexOf(1), 26400);
});

test('duration-only scripts, partial last frames, exact rounded boundaries and large random access', () => {
    const cut = createSceneTimeline({fps:30, scenes:[{id:'a',durationUs:33333},{id:'b',durationUs:33334}]});
    assert.equal(cut.durationUs, 66667);
    assert.equal(cut.frameCount, 2);
    assert.equal(cut.at(1).scene.id, 'b');
    for (const fps of [30, 24000 / 1001, 60000 / 1001]) {
        const end = Math.round(1000 * 1e6 / fps);
        for (const durationUs of [1, end - 1, end, end + 1]) {
            const t = createSceneTimeline({fps, durationUs, scenes:[{id:'test'}]});
            assert.equal(t.frameCount, durationUs === 1 ? 1 : durationUs > end ? 1001 : 1000);
            const last = t.at(t.frameCount - 1);
            assert.ok(last.durationUs > 0);
            assert.equal(last.timestampUs + last.durationUs, durationUs);
            assert.deepEqual(t.at(0), t[Symbol.iterator]().next().value);
        }
    }
    const huge = createSceneTimeline({fps:1e6, durationUs:4_000_000_000, scenes:[{id:'whole'}]});
    assert.equal(huge.at(3_999_999_999).localTimeUs, 3_999_999_999);
});

test('a sub-millisecond narration tail may extend the previous frame without moving any marker', async () => {
    const make = (durationUs, minLastFrameUs) => createSceneTimeline({fps:30, durationUs, minLastFrameUs,
        scenes:[{id:'one'}], markers:[{id:'last',timestampUs:durationUs-1}]});
    const t = make(100_500, 1000);
    assert.equal(t.frameCount, 3);
    assert.equal(t.at(2).durationUs, 33833);
    assert.equal(t.marker('last').timestampUs, 100499);
    assert.equal(make(100_500, 1).frameCount, 4);
    assert.equal(make(101_000, 1000).at(3).durationUs, 1000);
    assert.throws(() => make(500, 1000), RangeError);
    assert.throws(() => make(100_500, 33334), RangeError);
    const delays = [];
    await renderTimeline(t.source(canvas), {format:'apng',exporter:{async addFrame(_,d) {delays.push(d);}}});
    assert.deepEqual(delays, [33, 34, 34]);
    const end = [];
    await renderTimeline(t.source(canvas), {format:'mp4',exporter:{async addFrame(_,f) {end.push(f.timestampUs+f.durationUs);}}});
    assert.deepEqual(end, [33333, 66667, 100500]);
});

test('PNG, WebM and millisecond formats respect the shortened last frame', async () => {
    const t = createSceneTimeline({fps: 30, durationUs: 86_000, scenes: [{id:'one'}]});
    const surface = {...canvas(), convertToBlob: async () => new Blob(['frame'], {type:'image/png'})};
    const source = t.source(() => surface);
    const png = [];
    for await (const frame of createPngSequence(source)) png.push(frame.durationUs);
    assert.deepEqual(png, [33333, 33334, 19333]);
    for (const [format, delays] of [['webm',png], ['gif',[30,40,20]], ['apng',[33,34,19]], ['webp',[33,34,19]]]) {
        const actual = [];
        await renderTimeline(source, {format, exporter: {async addFrame(_, t) { actual.push(t.durationUs ?? t); }}});
        assert.deepEqual(actual, delays);
    }
    const tiny = createSceneTimeline({fps: 30, durationUs: 66_668, scenes: [{id:'one'}]});
    for (const format of ['gif','apng','webp']) {
        await assert.rejects(renderTimeline(tiny.source(assert.fail), {format, exporter:{addFrame:assert.fail}}), /too short/);
    }
});

test('strict external export ends at the final PCM sample with no extra silence', async () => {
    const pcm = mixAudio([{source:{sampleRate:44100, channels:[new Float32Array(5001).fill(0.5)]}}]);
    const t = createSceneTimeline({fps:30, durationUs:pcm.durationUs, scenes:[{id:'intro'}, {id:'end',startUs:99500}]});
    const f = fixtures(), audio = f.withAudio(1);
    audio.source = pcm;
    audio.config.sampleRate = pcm.sampleRate;
    const exporter = createExternalVideoExporter(f.options({audio}));
    try {
        await exporter.ready;
        const ids = [];
        await renderTimeline(t.source(frame => { ids.push(frame.scene.id); return canvas(); }), {format:'mp4', exporter});
        const result = await exporter.finish();
        assert.deepEqual(ids, ['intro','intro','intro','end']);
        assert.equal(result.durationUs, pcm.durationUs);
        assert.equal(f.stats.blocks.reduce((n, b) => n + b.channels[0].length, 0), 5001);
    } finally {exporter.dispose(); await exporter.closed;}
});

test('reject ambiguous edits, missing or duplicate ids, invalid ranges and inconsistent durations', () => {
    const scene = {id:'a'}, cue = {id:'cue', timestampUs:50};
    const make = options => createSceneTimeline({fps:30, durationUs:100, scenes:[scene], ...options});
    for (const scenes of [[], [{id:' '}], [{...scene, startUs:5}], [scene, {id:'b'}],
        [scene, {...scene, startUs:50}], [scene, {id:'b',startUs:0}], [scene, {id:'b',startUs:101}],
        [{...scene, durationUs:50}, {id:'b',startUs:51}], [{...scene, durationUs:0}],
        [{...scene, durationUs:99}], [{...scene, startMarker:'missing'}],
        [{...scene, startMarker:'x', startUs:0}], [{...scene, markers:[{id:'cue',offsetUs:100}]}],
        [{...scene, markers:[{id:'x',offsetUs:-1}]}], [{...scene, markers:[{id:'cue',offsetUs:1}]}]]) {
        assert.throws(() => make({scenes, markers:[cue]}));
    }
    for (const markers of [[cue, cue], [{...cue,timestampUs:100}], [{...cue,timestampUs:0.1}], [{...cue,id:''}]]) {
        assert.throws(() => make({markers}));
    }
    for (const durationUs of [undefined, 0, -1, 2.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) {
        assert.throws(() => make({durationUs}), RangeError);
    }
    assert.throws(() => make({fps:0}), RangeError);
    assert.throws(() => createSceneTimeline({fps:1,scenes:[{...scene,durationUs:Number.MAX_SAFE_INTEGER},
        {id:'b',durationUs:1}]}), RangeError);
    const cut = make({});
    for (const n of [-1, 0.5, NaN, 101]) assert.throws(() => cut.sample(n), RangeError);
    assert.throws(() => cut.at(1), RangeError);
    assert.throws(() => cut.scene('no'), /Unknown scene/);
    assert.throws(() => cut.marker('no'), /Unknown marker/);
    assert.throws(() => cut.markersBetween(51, 50), RangeError);
    assert.throws(() => cut.markersBetween(0, 101), RangeError);
    assert.throws(() => cut.source(null), TypeError);
    for (const durationUs of [33333, 66668]) {
        assert.throws(() => createFrameTimeline({fps:30, frameCount:2, durationUs}), RangeError);
    }
});

test('cancellation of one layout does not prevent rendering the other', async () => {
    const timeline = episode('profile', 87_015_000);
    const controller = new AbortController();
    const source = timeline.source(() => {controller.abort(); return canvas();}, controller.signal);
    await assert.rejects(renderTimeline(source, {format:'mp4', exporter:{addFrame:assert.fail}}), {name:'AbortError'});
    assert.equal(timeline.source(time => time.scene.id).render(timeline.at(0)), 'intro');
});
