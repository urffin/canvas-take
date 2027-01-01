import {importAudio as decode, type AudioDecoderAdapter} from './audio.js';
import {decodeWithFfmpeg} from './internal/audio-ffmpeg.mjs';

export type {AudioInput, AudioDecodeOptions, AudioDecoderAdapter, AudioImportOptions, ImportedAudio} from './audio.js';
export {mixAudio, type AudioMixTrack, type AudioMixOptions, type MixedAudio} from './audio.js';

/** Supply a trusted executable path, for example the path provided by ffmpeg-static. */
export function createFfmpegAudioDecoder(executable = 'ffmpeg'): AudioDecoderAdapter {
    if (typeof executable !== 'string' || !executable.trim()) throw new TypeError('Expected an FFmpeg executable path');
    return (data, options) => decodeWithFfmpeg(executable, data, options);
}

const ffmpeg = createFfmpegAudioDecoder();
export const importAudio: typeof decode = (input, options) =>
    decode(input, {...options, decoder: options?.decoder ?? ffmpeg});
