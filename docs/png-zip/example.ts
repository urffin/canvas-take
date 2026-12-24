import { createPngSequence, type PngFrame } from '@grundyjs/canvas-take/png';
import type { FrameSource } from '@grundyjs/canvas-take/timeline';
import { writePngZip, type PngZipResult } from '@grundyjs/canvas-take/zip';

export async function saveFrames(
    scene: FrameSource,
    file: FileSystemFileHandle,
    report: (written: number, total: number) => void,
): Promise<PngZipResult> {
    // Validate the renderer and timing before opening a file for writing.
    const frames = createPngSequence(scene);
    const output = await file.createWritable();
    return writePngZip(frames, output, {
        expectedFrames: scene.frameCount,
        includeTimeline: true,
        ...(scene.signal ? { signal: scene.signal } : {}),
        onProgress({ framesWritten }) {
            report(framesWritten, scene.frameCount);
        },
    });
}

export function writeToConsumer(
    frames: AsyncIterable<PngFrame>,
    consume: (chunk: Uint8Array<ArrayBuffer>) => Promise<void>,
    finish: () => Promise<void>,
    discard: (reason: unknown) => Promise<void>,
    signal: AbortSignal,
) {
    const output = new WritableStream<Uint8Array<ArrayBuffer>>({
        write: chunk => consume(chunk),
        close: finish,
        abort: discard,
    });
    return writePngZip(frames, output, {
        signal, prefix: 'shot', digits: 5, maxFrames: 50_000, maxOutputBytes: 2_000_000_000,
    });
}
