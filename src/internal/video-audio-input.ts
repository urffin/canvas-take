import type { AudioEncodeConfig, OfflineVideoOptions } from '../video.js';

function integer(value: number, name: string, minimum = 0): number {
    if (!Number.isSafeInteger(value) || value < minimum) throw new RangeError(`${name} must be a safe integer >= ${minimum}`);
    return value;
}
function text(value: string, name: string): string {
    if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${name} must be a nonempty string`);
    return value;
}
function rounded(value: number, multiplier: number, divisor: number): number {
    const n = (BigInt(value) * BigInt(multiplier) * 2n + BigInt(divisor)) / (BigInt(divisor) * 2n);
    return integer(Number(n), 'sample/timestamp arithmetic');
}

export function snapshotAudio(options: Pick<OfflineVideoOptions, 'audio' | 'audioCopy'>,
    limits: { maxAudioInputBytes?: number; maxPendingBytes: number }) {
    let audioConfig: AudioEncodeConfig | undefined, planes: Float32Array[] = [], sourceLength = 0;
    const copy = options.audioCopy, a = options.audio;
    if (copy !== undefined && a !== undefined) throw new TypeError('Choose either audio or audioCopy');
    const source = copy ?? a;
    if (source) {
        audioConfig = Object.freeze({ codec: text(source.config.codec, 'audio.codec'), bitstreamFormat: text(source.config.bitstreamFormat, 'audio.bitstreamFormat'),
            sampleRate: integer(source.config.sampleRate, 'sampleRate', 1), numberOfChannels: integer(source.config.numberOfChannels, 'numberOfChannels', 1), bitrate: integer(source.config.bitrate, 'audio.bitrate', 1) });
    }
    if (copy !== undefined) {
        if (!copy || typeof copy.create !== 'function') throw new TypeError('Invalid audioCopy source');
        sourceLength = integer(copy.presentationSamples, 'presentationSamples', 1);
        if (integer(copy.durationUs, 'durationUs', 1) !== rounded(sourceLength, 1_000_000, audioConfig!.sampleRate)) {
            throw new RangeError('audioCopy duration does not match sample count');
        }
        const bytes = integer(copy.byteLength, 'audioCopy byteLength', 1);
        if (limits.maxAudioInputBytes !== undefined && bytes > limits.maxAudioInputBytes) throw new RangeError('maxAudioInputBytes exceeded');
    } else if (a && audioConfig) {
        if (a.endPolicy !== 'error' && a.endPolicy !== 'trim-or-pad') throw new TypeError('audio.endPolicy must be error or trim-or-pad');
        if (a.source.sampleRate !== audioConfig.sampleRate || a.source.channels.length !== audioConfig.numberOfChannels) throw new RangeError('PCM configuration mismatch');
        sourceLength = integer(a.source.channels[0]?.length, 'PCM sample count', 1);
        const bytes = integer(sourceLength * audioConfig.numberOfChannels * 4, 'PCM byte size', 1);
        if (limits.maxAudioInputBytes !== undefined && bytes > limits.maxAudioInputBytes) throw new RangeError('maxAudioInputBytes exceeded');
        for (const plane of a.source.channels) {
            if (!(plane instanceof Float32Array) || !(plane.buffer instanceof ArrayBuffer) || plane.length !== sourceLength) throw new TypeError('PCM channels must be equal-length nonshared Float32Arrays');
            if (plane.some(sample => !Number.isFinite(sample) || sample < -1 || sample > 1)) throw new RangeError('PCM samples must be finite in [-1, 1]');
        }
        if (audioConfig.numberOfChannels * 4 > limits.maxPendingBytes) throw new RangeError('maxPendingBytes cannot hold one audio sample');
        planes = a.source.channels.map(plane => new Float32Array(plane));
    }
    return { audioConfig, planes, sourceLength, audioFactory: a?.encoder,
        audioCopy: copy, audioPolicy: copy ? 'error' as const : a?.endPolicy };
}
