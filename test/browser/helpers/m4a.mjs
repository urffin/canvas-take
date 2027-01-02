import { importM4aAudio } from '/dist/video-m4a.js';
import { createOfflineVideoExporter } from '/dist/video.js';
import { createWebCodecsVideoEncoder } from '/dist/video-webcodecs.js';
import { createMp4Muxer } from '/dist/video-mp4.js';
import { createSceneTimeline, renderTimeline } from '/dist/timeline.js';

export async function copyNarration(file) {
    const audioCopy = await importM4aAudio(file);
    return renderNarration(audioCopy, {audioCopy});
}

export async function renderEpisode(file, portrait) {
    const audioCopy = await importM4aAudio(file);
    const timeline = createSceneTimeline({
        fps: 25, durationUs: audioCopy.durationUs, minLastFrameUs: 1000,
        markers: [{id:'word',timestampUs:170000}],
        scenes: [{id:'intro'}, {id:'demo',startMarker:'word',markers:[{id:'flash',offsetUs:100000}]}]
    });
    const video = createWebCodecsVideoEncoder();
    const config = {codec:'avc1.42E01F', bitstreamFormat:'avc', width:portrait?90:160, height:portrait?160:90, bitrate:500000};
    const support = await video.checkSupport(config);
    if (!support.supported) return {unsupported:support.reason};
    const surface = document.createElement('canvas');
    surface.width = config.width;
    surface.height = config.height;
    const ctx = surface.getContext('2d');
    const source = timeline.source(({scene, lastMarker}) => {
        ctx.fillStyle = scene.id === 'intro' ? 'black' : lastMarker.id === 'flash' ? 'white' : '#808080';
        ctx.fillRect(0, 0, surface.width, surface.height);
        return surface;
    });
    const exporter = await createOfflineVideoExporter({video:{encoder:video,config}, audioCopy, muxer:createMp4Muxer()});
    try {
        await renderTimeline(source, {format:'mp4',exporter});
        const result = await exporter.finish();
        return {durationUs:result.durationUs, samples:result.audioPresentationSamples,
            frames:result.videoFrames, bytes:[...new Uint8Array(await result.blob.arrayBuffer())]};
    } finally {exporter.dispose();}
}

export async function encodeNarration(file) {
    const {importAudio} = await import('/dist/audio.js');
    return encodePcm(await importAudio(file));
}

export async function encodePcm(source) {
    const {createAacAudioEncoder} = await import('/dist/video-aac.js');
    const config = {codec:'mp4a.40.2', bitstreamFormat:'aac', sampleRate:source.sampleRate,
        numberOfChannels:source.numberOfChannels, bitrate:128000};
    return renderNarration(source, {audio: {source, config, endPolicy:'error', encoder:createAacAudioEncoder()}});
}

async function renderNarration(source, options) {
    const encoder = createWebCodecsVideoEncoder();
    const config = { codec: 'avc1.42E01F', bitstreamFormat: 'avc', width: 160, height: 90, bitrate: 500000 };
    const support = await encoder.checkSupport(config);
    if (!support.supported) return { unsupported: support.reason, samples: source.presentationSamples };
    const canvas = document.createElement('canvas');
    canvas.width = config.width;
    canvas.height = config.height;
    const context = canvas.getContext('2d');
    const exporter = await createOfflineVideoExporter({ video: { encoder, config }, ...options, muxer: createMp4Muxer() });
    try {
        for (let i = 0; i < 10; i++) {
            context.fillStyle = i % 2 ? 'white' : 'black';
            context.fillRect(0, 0, canvas.width, canvas.height);
            const timestampUs = Math.round(i * source.durationUs / 10);
            const end = Math.round((i + 1) * source.durationUs / 10);
            await exporter.addFrame(canvas, { timestampUs, durationUs: end - timestampUs });
        }
        const result = await exporter.finish();
        return { samples: result.audioPresentationSamples, durationUs: result.durationUs,
            frames: result.videoFrames, bytes: [...new Uint8Array(await result.blob.arrayBuffer())] };
    } finally { exporter.dispose(); }
}
