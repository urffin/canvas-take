/** Constant frame rate. A timeline may be traversed multiple times without drawing. */
export interface TimelineOptions {
    readonly frameCount: number;
    readonly fps: number;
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

export function createFrameTimeline({ frameCount, fps }: TimelineOptions): FrameTimeline {
    if (!Number.isSafeInteger(frameCount) || frameCount < 1 || !Number.isSafeInteger(frameCount * 1_000_000)) {
        throw new RangeError('frameCount must be a positive integer with a safe microsecond numerator');
    }
    if (!Number.isFinite(fps) || fps <= 0 || fps > 1_000_000) throw new RangeError('fps must be in (0, 1000000]');
    const boundary = (index: number) => Math.round(index * 1_000_000 / fps);
    const durationUs = boundary(frameCount);
    if (!Number.isSafeInteger(durationUs)) throw new RangeError('Unsafe timeline duration');
    function at(index: number): TimelineFrame {
        if (!Number.isInteger(index) || index < 0 || index >= frameCount) throw new RangeError('Frame index out of bounds');
        const timestampUs = boundary(index);
        const durationUs = boundary(index + 1) - timestampUs;
        if (durationUs < 1) throw new RangeError('Invalid frame duration');
        return { index, timestampUs, durationUs };
    }
    return Object.freeze({
        frameCount, fps, durationUs, at,
        *[Symbol.iterator]() {
            for (let i = 0; i < frameCount; i++) yield at(i);
        }
    });
}

// Round absolute boundaries in the target time base. Rounding each delay
// independently would shorten 30 fps GIF by 100 ms per second.
function frameWriter({ format, exporter }: TimelineTarget, fps: number) {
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
            const boundary = (index: number) => Math.round(index * (1000 / unitMs) / fps);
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
    const write = frameWriter(target, timeline.fps);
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
