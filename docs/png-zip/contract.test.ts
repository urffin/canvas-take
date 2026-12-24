import { createPngSequence, type PngFrame } from '@grundyjs/canvas-take/png';
import { writePngZip, type PngZipResult } from '@grundyjs/canvas-take/zip';

declare const canvas: OffscreenCanvas;
declare const output: WritableStream<Uint8Array>;
declare const other: AsyncIterable<Blob>;
declare const raw: ReadableStream<Uint8Array>;
declare const source: AsyncIterable<PngFrame>;

const frames = createPngSequence({ fps: 30, frameCount: 60, render: () => canvas });
const result: Promise<PngZipResult> = writePngZip(frames, output, {
    onProgress(event) {
        const phase: 'writing' | 'finalizing' = event.phase;
        void phase;
        // @ts-expect-error Progress snapshots are read-only.
        event.framesWritten++;
    },
});
void result;
// @ts-expect-error Bare blobs carry no timing or dimensions.
void writePngZip(other, output);
// @ts-expect-error The sink must accept writes.
void writePngZip(source, raw);
// @ts-expect-error No filename callback or arbitrary paths.
void writePngZip(source, output, { filename: () => '../entry.png' });
// @ts-expect-error Only STORE is in scope.
void writePngZip(source, output, { compression: 'deflate' });
// @ts-expect-error No archive Blob is returned.
const archive: Promise<Blob> = writePngZip(source, output);
