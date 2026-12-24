import { createFrameTimeline, type FrameSource, type TimelineFrame } from './timeline.js';

export type PngFrameTiming = TimelineFrame;

export interface PngFrame extends PngFrameTiming {
    readonly width: number;
    readonly height: number;
    /** A complete, independently decodable image/png. */
    readonly blob: Blob;
}

type Surface = HTMLCanvasElement | OffscreenCanvas;
export interface PngSequenceOptions extends FrameSource {
    /** Inclusive limit checked before each PNG encode. */
    readonly maxFramePixels?: number;
}

/** Single pass. At most one outstanding next() call. */
export interface PngSequence extends AsyncIterableIterator<PngFrame, void, undefined> {
    [Symbol.asyncIterator](): PngSequence;
    return(): Promise<IteratorReturnResult<void>>;
}

function done(): IteratorReturnResult<void> {
    return { done: true, value: undefined };
}

function encode(canvas: Surface): Promise<Blob | null> {
    if ('convertToBlob' in canvas && typeof canvas.convertToBlob === 'function') {
        return canvas.convertToBlob({ type: 'image/png' });
    }
    if ('toBlob' in canvas && typeof canvas.toBlob === 'function') {
        return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    }
    throw new DOMException('No native PNG encoder on this canvas', 'NotSupportedError');
}

/** Request, encode and release one drawing per pull. No prefetch or frame cache. */
export function createPngSequence(options: PngSequenceOptions): PngSequence {
    const timeline = createFrameTimeline(options);
    const { maxFramePixels } = options;
    let { render, signal }: Partial<PngSequenceOptions> = options;
    if (typeof render !== 'function') throw new TypeError('PNG requires a render function');
    if (signal !== undefined && !(signal instanceof AbortSignal)) throw new TypeError('Expected an AbortSignal');
    if (maxFramePixels !== undefined && (!Number.isSafeInteger(maxFramePixels) || maxFramePixels < 1)) {
        throw new RangeError('maxFramePixels must be a positive safe integer');
    }
    let index = 0, width = 0, height = 0;
    let pending: Promise<void> | undefined;
    let closing: 'return' | 'abort' | undefined;

    function release() {
        render = undefined;
        signal = undefined;
    }
    function stopped() {
        if (closing === 'return') return true;
        if (closing === 'abort' || signal?.aborted) throw new DOMException('PNG export aborted', 'AbortError');
        return false;
    }
    async function pull(): Promise<IteratorResult<PngFrame, void>> {
        try {
            if (stopped()) return done();
            const time = timeline.at(index);
            const canvas = await render!({ ...time });
            if (stopped()) return done();
            if (!canvas || typeof canvas.getContext !== 'function') throw new TypeError('Expected a canvas');
            const { width: w, height: h } = canvas;
            if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) || w < 1 || h < 1 ||
                !Number.isSafeInteger(w * h) || (maxFramePixels !== undefined && w * h > maxFramePixels) ||
                (index > 0 && (width !== w || height !== h))) {
                throw new RangeError('Invalid, changed or oversized PNG dimensions');
            }
            width = w;
            height = h;
            const blob = await encode(canvas);
            if (stopped()) return done();
            if (!blob || blob.type !== 'image/png' || !blob.size || typeof blob.arrayBuffer !== 'function') {
                throw new DOMException('Expected a nonempty PNG Blob', 'EncodingError');
            }
            const value = { ...time, width, height, blob };
            if (++index === timeline.frameCount) release();
            return { done: false, value };
        } catch (error) {
            try {
                if (stopped()) return done();
                throw error;
            } finally { release(); }
        } finally {
            pending = undefined;
        }
    }
    return {
        [Symbol.asyncIterator]() { return this; },
        next() {
            if (pending) return Promise.reject(new DOMException('A PNG pull is pending', 'InvalidStateError'));
            if (!render) return Promise.resolve(done());
            // Install the guard before calling user code, including synchronous renderers.
            const result = Promise.resolve().then(pull);
            pending = result.then(() => {}, () => {});
            return result;
        },
        async return() {
            closing ??= signal?.aborted ? 'abort' : 'return';
            release();
            await pending;
            return done();
        }
    };
}
