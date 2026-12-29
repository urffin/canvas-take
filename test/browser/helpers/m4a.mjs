import { importM4aAudio } from '/dist/video-m4a.js';
import { createOfflineVideoExporter } from '/dist/video.js';
import { createWebCodecsVideoEncoder } from '/dist/video-webcodecs.js';
import { createMp4Muxer } from '/dist/video-mp4.js';

export async function copyNarration(file) {
    const audioCopy = await importM4aAudio(file);
    const encoder = createWebCodecsVideoEncoder();
    const config = { codec: 'avc1.42E01F', bitstreamFormat: 'avc', width: 160, height: 90, bitrate: 500000 };
    const support = await encoder.checkSupport(config);
    if (!support.supported) return { unsupported: support.reason, samples: audioCopy.presentationSamples };
    const canvas = document.createElement('canvas');
    canvas.width = config.width;
    canvas.height = config.height;
    const context = canvas.getContext('2d');
    const exporter = await createOfflineVideoExporter({ video: { encoder, config }, audioCopy, muxer: createMp4Muxer() });
    try {
        for (let i = 0; i < 10; i++) {
            context.fillStyle = i % 2 ? 'white' : 'black';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const timestampUs = Math.round(i * audioCopy.durationUs / 10);
            const end = Math.round((i + 1) * audioCopy.durationUs / 10);
            await exporter.addFrame(canvas, { timestampUs, durationUs: end - timestampUs });
        }
        const result = await exporter.finish();
        return { samples: result.audioPresentationSamples, durationUs: result.durationUs,
            frames: result.videoFrames, bytes: [...new Uint8Array(await result.blob.arrayBuffer())] };
    } finally { exporter.dispose(); }
}
