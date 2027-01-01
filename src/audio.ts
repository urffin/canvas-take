import type { PreparedAudio } from './video.js';
export {mixAudio, type AudioMixTrack, type AudioMixOptions, type MixedAudio} from './internal/audio-mix.js';

export type AudioInput = Blob | ArrayBuffer | Uint8Array;

export interface AudioDecodeOptions {
    readonly sampleRate: 44100 | 48000;
    readonly maxPcmBytes: number;
    readonly signal?: AbortSignal;
}

/** The decoder owns the input copy. Return planar PCM at the requested rate. */
export type AudioDecoderAdapter = (data: ArrayBuffer, options: AudioDecodeOptions) => Promise<PreparedAudio>;

export interface AudioImportOptions {
    /** Defaults to 48000 Hz, suitable for both Opus and AAC. */
    readonly sampleRate?: 44100 | 48000;
    readonly maxInputBytes?: number;
    readonly maxPcmBytes?: number;
    readonly signal?: AbortSignal;
    readonly decoder?: AudioDecoderAdapter;
}

export interface ImportedAudio extends PreparedAudio {
    readonly sampleRate: 44100 | 48000;
    readonly numberOfChannels: 1 | 2;
    /** Number of samples per channel. */
    readonly presentationSamples: number;
    readonly durationUs: number;
}

function waitFor<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return work;
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
        work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
    });
}

const webAudio: AudioDecoderAdapter = async (data, {sampleRate, maxPcmBytes, signal}) => {
    if (typeof OfflineAudioContext === 'undefined') {
        throw new DOMException('Web Audio unavailable. Supply an audio decoder.', 'NotSupportedError');
    }
    const context = new OfflineAudioContext(1, 1, sampleRate);
    const audio = await context.decodeAudioData(data);
    signal?.throwIfAborted();
    if (audio.numberOfChannels > 2) throw new DOMException('Expected mono or stereo audio', 'NotSupportedError');
    if (audio.length * audio.numberOfChannels * 4 > maxPcmBytes) throw new RangeError('maxPcmBytes exceeded');
    return {sampleRate: audio.sampleRate, channels: Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i))};
};

function limit(value: number, name: string) {
    if (!Number.isSafeInteger(value) || value < 1) throw new RangeError('Invalid ' + name);
    return value;
}

/** Decode one file to a caller-owned source for either offline video exporter. */
export async function importAudio(input: AudioInput, options: AudioImportOptions = {}): Promise<ImportedAudio> {
    const {sampleRate = 48000, signal, decoder = webAudio} = options;
    signal?.throwIfAborted();
    if (sampleRate !== 48000 && sampleRate !== 44100) throw new RangeError('Expected sampleRate 44100 or 48000');
    if (typeof decoder !== 'function') throw new TypeError('Expected an audio decoder');
    const maxInputBytes = limit(options.maxInputBytes ?? 64 * 1024 * 1024, 'maxInputBytes');
    const maxPcmBytes = limit(options.maxPcmBytes ?? 256 * 1024 * 1024, 'maxPcmBytes');
    if (!(input instanceof Blob || input instanceof ArrayBuffer || input instanceof Uint8Array) ||
        (input instanceof Uint8Array && !(input.buffer instanceof ArrayBuffer))) {
        throw new TypeError('Expected Blob, ArrayBuffer or nonshared Uint8Array');
    }
    const size = input instanceof Blob ? input.size : input.byteLength;
    if (!size) throw new RangeError('Empty audio input');
    if (size > maxInputBytes) throw new RangeError('maxInputBytes exceeded');
    // decodeAudioData may detach its input. Snapshot byte views before the first await.
    const data = input instanceof Blob ? await waitFor(input.arrayBuffer(), signal)
        : input instanceof ArrayBuffer ? input.slice(0) : new Uint8Array(input).buffer;
    signal?.throwIfAborted();
    if (data.byteLength !== size) throw new RangeError('Audio input size changed');
    const decoded = await waitFor(decoder(data, {sampleRate, maxPcmBytes, signal}), signal);
    signal?.throwIfAborted();
    if (decoded.sampleRate !== sampleRate) throw new RangeError('Decoder returned a different sample rate');
    const count = decoded.channels.length;
    if (count !== 1 && count !== 2) throw new DOMException('Expected mono or stereo audio', 'NotSupportedError');
    const length = decoded.channels[0]?.length;
    if (!length) throw new RangeError('Empty decoded audio');
    if (count * length * 4 > maxPcmBytes) throw new RangeError('maxPcmBytes exceeded');
    const channels: Float32Array[] = [];
    for (const plane of decoded.channels) {
        if (!(plane instanceof Float32Array) || !(plane.buffer instanceof ArrayBuffer) || plane.length !== length) {
            throw new TypeError('Expected equal-length nonshared Float32Array channels');
        }
        const output = new Float32Array(length);
        for (let i = 0; i < length; i++) {
            const value = plane[i];
            if (!Number.isFinite(value)) throw new RangeError('Non-finite PCM sample');
            // Lossy decoders and resampling filters can overshoot full scale.
            output[i] = Math.max(-1, Math.min(1, value));
        }
        channels.push(output);
    }
    return Object.freeze({sampleRate, channels: Object.freeze(channels), numberOfChannels: count,
        presentationSamples: length, durationUs: Math.round(length * 1_000_000 / sampleRate)});
}
