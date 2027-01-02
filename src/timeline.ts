/** Constant frame rate, with an optional exact endpoint. */
export interface TimelineOptions {
    readonly frameCount: number;
    readonly fps: number;
    /** Exact end of the last frame, e.g. the narration duration. */
    readonly durationUs?: number;
    /** Allow the last frame to absorb a shorter remainder. Defaults to 1 µs. */
    readonly minLastFrameUs?: number;
}

export interface TimelineFrame {
    readonly index: number;
    readonly timestampUs: number;
    readonly durationUs: number;
}

export interface FrameTimeline extends TimelineOptions, Iterable<TimelineFrame> {
    readonly durationUs: number;
    /** Zero-based random access in constant space. */
    at(index: number): TimelineFrame;
}

type Surface = HTMLCanvasElement | OffscreenCanvas;
export interface FrameSource extends TimelineOptions {
    /** Return a finished drawing. The surface may be reused on the next call. */
    readonly render: (time: TimelineFrame) => Surface | Promise<Surface>;
    readonly signal?: AbortSignal;
}

/** Only addFrame is borrowed. The caller owns finish, dispose and the encoded output. */
export type TimelineTarget =
    | { readonly format: 'gif' | 'apng' | 'webp';
        readonly exporter: { addFrame(canvas: Surface, durationMs: number): Promise<void> } }
    | { readonly format: 'mp4' | 'webm';
        readonly exporter: { addFrame(canvas: Surface, time: TimelineFrame): Promise<void> } };

function checkFps(fps: number) {
    if (!Number.isFinite(fps) || fps <= 0 || fps > 1_000_000) throw new RangeError('fps must be in (0, 1000000]');
}

function checkMinimum(minimum: number, fps: number) {
    if (!Number.isSafeInteger(minimum) || minimum < 1 || minimum > Math.floor(1_000_000 / fps)) {
        throw new RangeError('minLastFrameUs must fit within one frame');
    }
}

export function createFrameTimeline({ frameCount, fps, durationUs: end, minLastFrameUs = 1 }: TimelineOptions): FrameTimeline {
    if (!Number.isSafeInteger(frameCount) || frameCount < 1 || !Number.isSafeInteger(frameCount * 1_000_000)) {
        throw new RangeError('frameCount must be a positive integer with a safe microsecond numerator');
    }
    checkFps(fps);
    checkMinimum(minLastFrameUs, fps);
    const boundary = (index: number) => Math.round(index * 1_000_000 / fps);
    const durationUs = end === undefined ? boundary(frameCount) : end;
    if (!Number.isSafeInteger(durationUs) || durationUs - boundary(frameCount - 1) < minLastFrameUs ||
        durationUs - boundary(frameCount) >= minLastFrameUs) {
        throw new RangeError('durationUs does not match frameCount and minLastFrameUs');
    }
    function at(index: number): TimelineFrame {
        if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new RangeError('Frame index out of bounds');
        const timestampUs = boundary(index);
        const next = index + 1 === frameCount ? durationUs : boundary(index + 1);
        if (next <= timestampUs) throw new RangeError('Invalid frame duration');
        return { index, timestampUs, durationUs: next - timestampUs };
    }
    return Object.freeze({
        frameCount, fps, durationUs, minLastFrameUs, at,
        *[Symbol.iterator]() {
            for (let i = 0; i < frameCount; i++) yield at(i);
        }
    });
}

// Round absolute boundaries in the target time base. Rounding each delay
// independently would shorten 30 fps GIF by 100 ms per second.
function frameWriter({ format, exporter }: TimelineTarget, {fps, frameCount, durationUs}: FrameTimeline) {
    if (typeof exporter?.addFrame !== 'function') throw new TypeError('Expected exporter.addFrame');
    switch (format) {
        case 'mp4':
        case 'webm':
            return (canvas: Surface, time: TimelineFrame) => exporter.addFrame(canvas, time);
        case 'gif':
        case 'apng':
        case 'webp': {
            const unitMs = format === 'gif' ? 10 : 1;
            const maxMs = format === 'gif' ? 655350 : format === 'apng' ? 65535 : 16777215;
            if (fps > 1000 / unitMs || fps < 1000 / maxMs) {
                throw new RangeError('Frame rate outside the delay range for ' + format);
            }
            const adjusted = durationUs !== Math.round(frameCount * 1_000_000 / fps);
            const boundary = (index: number) => adjusted && index === frameCount
                ? Math.round(durationUs / (1000 * unitMs)) : Math.round(index * (1000 / unitMs) / fps);
            const lastDelay = (boundary(frameCount) - boundary(frameCount - 1)) * unitMs;
            if (lastDelay < unitMs) throw new RangeError('Last frame too short for ' + format);
            if (lastDelay > maxMs) throw new RangeError('Last frame too long for ' + format);
            return (canvas: Surface, { index }: TimelineFrame) =>
                exporter.addFrame(canvas, (boundary(index + 1) - boundary(index)) * unitMs);
        }
        default: throw new TypeError('Unsupported timeline format');
    }
}

/** Feed a fresh offline exporter sequentially. Pass the same signal to the exporter to cancel pending work. */
export async function renderTimeline(source: FrameSource, target: TimelineTarget): Promise<void> {
    const timeline = createFrameTimeline(source);
    const { render, signal } = source;
    if (typeof render !== 'function') throw new TypeError('Expected a render function');
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('Expected an AbortSignal');
    const write = frameWriter(target, timeline);
    function checkAbort() {
        if (signal?.aborted) throw new DOMException('Timeline aborted', 'AbortError');
    }
    for (const time of timeline) {
        checkAbort();
        const canvas = await render({ ...time });
        checkAbort();
        await write(canvas, time);
        checkAbort();
    }
}

export interface MarkerSpec {
    readonly id: string;
    /** Absolute position in the approved narration. */
    readonly timestampUs: number;
}

export interface SceneSpec {
    readonly id: string;
    /** Use either an absolute start or a named narration marker. */
    readonly startUs?: number;
    readonly startMarker?: string;
    /** Omit to end at the next scene start or the timeline end. */
    readonly durationUs?: number;
    /** Actions that move with the scene when its start changes. */
    readonly markers?: readonly {readonly id: string; readonly offsetUs: number}[];
}

export interface SceneTimelineOptions {
    readonly fps: number;
    /** Use audioCopy.durationUs, imported PCM duration or the end of the last scene. */
    readonly durationUs?: number;
    /** Fold a shorter tail into the previous frame, e.g. 1000 for MP4. */
    readonly minLastFrameUs?: number;
    readonly scenes: readonly SceneSpec[];
    readonly markers?: readonly MarkerSpec[];
}

export interface TimelineScene {
    readonly id: string;
    readonly startUs: number;
    readonly endUs: number;
    readonly durationUs: number;
}

export interface TimelineMarker extends MarkerSpec {
    readonly sceneId: string;
    readonly offsetUs: number;
}

export interface SceneTime {
    readonly timestampUs: number;
    readonly scene: TimelineScene;
    readonly localTimeUs: number;
    /** Fraction of elapsed scene time. Equals 1 at the timeline end. */
    readonly progress: number;
    /** Latest marker in this scene at or before the requested time. */
    readonly lastMarker?: TimelineMarker;
}

export interface SceneFrame extends TimelineFrame, SceneTime {}

export interface SceneTimeline extends FrameTimeline {
    readonly scenes: readonly TimelineScene[];
    readonly markers: readonly TimelineMarker[];
    scene(id: string): TimelineScene;
    marker(id: string): TimelineMarker;
    /** All cues in [startUs, endUs), including simultaneous cues. */
    markersBetween(startUs: number, endUs: number): readonly TimelineMarker[];
    /** Seek directly to any time, including the exact end for paused previews. */
    sample(timestampUs: number): SceneTime;
    at(index: number): SceneFrame;
    [Symbol.iterator](): IterableIterator<SceneFrame>;
    /** Bind a layout to this timeline without changing its timing. */
    source(render: (frame: SceneFrame) => Surface | Promise<Surface>, signal?: AbortSignal): FrameSource;
}

function timeUs(value: number, name: string) {
    if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid ' + name);
    return value;
}

function register<T extends {id: string}>(map: Map<string, T>, item: T, kind: string) {
    if (typeof item.id !== 'string' || !item.id.trim()) throw new TypeError('Expected a nonempty ' + kind + ' id');
    if (map.has(item.id)) throw new RangeError('Duplicate ' + kind + ' id: ' + item.id);
    map.set(item.id, Object.freeze(item));
}

function lookup<T>(map: Map<string, T>, id: string, kind: string): T {
    const item = map.get(id);
    if (!item) throw new RangeError('Unknown ' + kind + ': ' + id);
    return item;
}

/** Find the first item satisfying a monotone predicate, or the end of the list. */
function lowerBound<T>(items: readonly T[], test: (item: T) => boolean) {
    let lo = 0, hi = items.length;
    while (lo < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (test(items[mid])) hi = mid;
        else lo = mid + 1;
    }
    return lo;
}

/** Build a gapless sequence once. Sampling never draws or advances a playback cursor. */
export function createSceneTimeline(options: SceneTimelineOptions): SceneTimeline {
    const {fps, scenes: specs, markers: cues = [], minLastFrameUs = 1} = options;
    checkFps(fps);
    checkMinimum(minLastFrameUs, fps);
    if (!Array.isArray(specs) || !specs.length) throw new TypeError('Expected at least one scene');
    if (!Array.isArray(cues)) throw new TypeError('Expected a marker list');
    const absolute = new Map<string, MarkerSpec>();
    for (const {id, timestampUs} of cues) {
        register(absolute, {id, timestampUs: timeUs(timestampUs, 'timestampUs')}, 'marker');
    }

    // Resolve shared boundaries from either side. An explicit duration is a
    // constraint, so editing the voice track cannot silently stretch a scene.
    const edges: number[] = [];
    function setEdge(index: number, value: number) {
        timeUs(value, 'scene boundary');
        if (edges[index] !== undefined && edges[index] !== value) {
            throw new RangeError('Conflicting scene boundary at index ' + index);
        }
        edges[index] = value;
    }
    setEdge(0, 0);
    if (options.durationUs !== undefined) setEdge(specs.length, options.durationUs);
    for (const [i, spec] of specs.entries()) {
        if (spec.startMarker !== undefined) {
            if (spec.startUs !== undefined) throw new TypeError('Choose startUs or startMarker');
            setEdge(i, lookup(absolute, spec.startMarker, 'narration marker').timestampUs);
        } else if (spec.startUs !== undefined) setEdge(i, spec.startUs);
        if (edges[i] === undefined) throw new RangeError('Missing start for scene ' + spec.id);
        if (spec.durationUs !== undefined) setEdge(i + 1, edges[i] + timeUs(spec.durationUs, 'durationUs'));
    }
    const durationUs = edges[specs.length];
    if (durationUs === undefined) throw new RangeError('Missing timeline durationUs or final scene duration');
    const sceneMap = new Map<string, TimelineScene>();
    for (const [i, {id}] of specs.entries()) {
        const startUs = edges[i], endUs = edges[i + 1];
        if (startUs >= endUs) throw new RangeError('Scenes must have increasing boundaries: ' + id);
        register(sceneMap, {id, startUs, endUs, durationUs: endUs - startUs}, 'scene');
    }
    const scenes = Object.freeze([...sceneMap.values()]);
    const sceneAt = (t: number) => scenes[lowerBound(scenes, scene => scene.startUs > t) - 1];
    const markerMap = new Map<string, TimelineMarker>();
    for (const {id, timestampUs} of absolute.values()) {
        if (timestampUs >= durationUs) throw new RangeError('Marker outside timeline: ' + id);
        const scene = sceneAt(timestampUs);
        register(markerMap, {id, timestampUs, sceneId: scene.id, offsetUs: timestampUs - scene.startUs}, 'marker');
    }
    for (const [i, spec] of specs.entries()) {
        const scene = scenes[i];
        if (spec.markers === undefined) continue;
        if (!Array.isArray(spec.markers)) throw new TypeError('Expected a scene marker list');
        for (const {id, offsetUs} of spec.markers) {
            if (timeUs(offsetUs, 'offsetUs') >= scene.durationUs) throw new RangeError('Marker outside scene: ' + id);
            register(markerMap, {id, sceneId: scene.id, offsetUs, timestampUs: scene.startUs + offsetUs}, 'marker');
        }
    }
    const markers = Object.freeze([...markerMap.values()].sort((a, b) => a.timestampUs - b.timestampUs));
    function checkTime(t: number) {
        if (timeUs(t, 'timestampUs') > durationUs) throw new RangeError('Time outside timeline');
    }
    function sample(timestampUs: number): SceneTime {
        checkTime(timestampUs);
        const scene = sceneAt(timestampUs);
        const localTimeUs = timestampUs - scene.startUs;
        const last = markers[lowerBound(markers, m => m.timestampUs > timestampUs) - 1];
        return {timestampUs, scene, localTimeUs, progress: localTimeUs / scene.durationUs,
            lastMarker: last?.sceneId === scene.id ? last : undefined};
    }

    // Count rounded frame starts strictly before the endpoint. At fractional
    // rates a naive ceil can create a zero-length trailing frame.
    let frameCount = Math.ceil(durationUs * fps / 1_000_000);
    const tail = durationUs - Math.round((frameCount - 1) * 1_000_000 / fps);
    if (frameCount > 1 && tail < minLastFrameUs) frameCount--;
    const frames = createFrameTimeline({fps, frameCount, durationUs, minLastFrameUs});
    function at(index: number): SceneFrame {
        const frame = frames.at(index);
        return {...frame, ...sample(frame.timestampUs)};
    }
    const timeline: SceneTimeline = {
        fps, frameCount, durationUs, minLastFrameUs, scenes, markers, sample, at,
        scene: id => lookup(sceneMap, id, 'scene'),
        marker: id => lookup(markerMap, id, 'marker'),
        markersBetween(startUs, endUs) {
            checkTime(startUs);
            checkTime(endUs);
            if (endUs < startUs) throw new RangeError('Reversed marker interval');
            return markers.slice(lowerBound(markers, m => m.timestampUs >= startUs),
                lowerBound(markers, m => m.timestampUs >= endUs));
        },
        *[Symbol.iterator]() {
            for (let i = 0; i < frameCount; i++) yield at(i);
        },
        source(render, signal) {
            if (typeof render !== 'function') throw new TypeError('Expected a scene render function');
            return {fps, frameCount, durationUs, minLastFrameUs, signal,
                render: frame => render({...frame, ...sample(frame.timestampUs)})};
        }
    };
    return Object.freeze(timeline);
}
