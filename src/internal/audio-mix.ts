import type { ImportedAudio } from '../audio.js';
import type { PreparedAudio } from '../video.js';

export interface AudioMixTrack {
    readonly source: PreparedAudio;
    /** Position on the output timeline, in microseconds. */
    readonly startUs?: number;
    /** Skip this much of the source on every pass. */
    readonly offsetUs?: number;
    /** Maximum playing time, including repetitions. */
    readonly durationUs?: number;
    /** Repeat from offsetUs to the end. Requires a track or mix duration. */
    readonly loop?: boolean;
    /** Nonnegative linear multiplier, default 1. */
    readonly gain?: number;
    readonly fadeInUs?: number;
    readonly fadeOutUs?: number;
}

export interface AudioMixOptions {
    /** Trim or pad to this length. Defaults to the last track end. */
    readonly durationUs?: number;
    /** Defaults to stereo if any input is stereo, otherwise mono. */
    readonly numberOfChannels?: 1 | 2;
    /** Clamp the final sum (default), or reject any overload. */
    readonly clipping?: 'clamp' | 'error';
    /** Output PCM budget, default 256 MiB. */
    readonly maxPcmBytes?: number;
}

export interface MixedAudio extends ImportedAudio {
    /** Largest absolute sample value across all channels before clamping. */
    readonly peak: number;
    /** Number of individual channel values outside [-1, 1] before clamping. */
    readonly clippedSamples: number;
}

function samples(us: number, rate: number, name: string, required = false): number {
    if (!Number.isSafeInteger(us) || us < 0) throw new RangeError('Invalid ' + name);
    const count = Number((BigInt(us) * BigInt(rate) + 500_000n) / 1_000_000n);
    if (!count && required) throw new RangeError(name + ' must span at least one sample');
    return count;
}

function prepareTrack(track: AudioMixTrack, rate: number, limit: number | undefined) {
    const {source, gain = 1, loop = false, startUs = 0, offsetUs = 0, fadeInUs = 0, fadeOutUs = 0} = track;
    if (source.sampleRate !== rate) throw new RangeError('All tracks must have the same sampleRate');
    const {channels} = source;
    if (!Array.isArray(channels) || (channels.length !== 1 && channels.length !== 2)) {
        throw new TypeError('Expected mono or stereo audio');
    }
    const length = channels[0]?.length;
    for (const plane of channels) {
        if (!(plane instanceof Float32Array) || !(plane.buffer instanceof ArrayBuffer) || !length || plane.length !== length) {
            throw new TypeError('Expected nonempty equal-length nonshared Float32Array channels');
        }
    }
    if (!Number.isFinite(gain) || gain < 0) throw new RangeError('Invalid gain');
    if (typeof loop !== 'boolean') throw new TypeError('Expected a boolean loop');
    const start = samples(startUs, rate, 'startUs');
    const offset = samples(offsetUs, rate, 'offsetUs');
    if (offset >= length) throw new RangeError('offsetUs is outside the source');
    const available = length - offset;
    const duration = track.durationUs === undefined ? undefined : samples(track.durationUs, rate, 'durationUs', true);
    if (loop && duration === undefined && limit === undefined) throw new RangeError('loop requires durationUs');
    const span = Math.min(duration ?? Infinity, loop ? Infinity : available);
    const end = Math.min(start + span, limit ?? Infinity);
    return {channels, start, end, offset, available, gain,
        fadeIn: samples(fadeInUs, rate, 'fadeInUs'), fadeOut: samples(fadeOutUs, rate, 'fadeOutUs')};
}

function addTrack(track: ReturnType<typeof prepareTrack>, sums: Float64Array[], base: number, stop: number) {
    const {channels, start, end, offset, available, gain, fadeIn, fadeOut} = track;
    const [left, right] = channels;
    const until = Math.min(stop, end);
    let index = offset + (Math.max(base, start) - start) % available;
    for (let i = Math.max(base, start); i < until; i++) {
        let level = gain;
        if (i - start < fadeIn) level *= (i - start) / fadeIn;
        if (end - 1 - i < fadeOut) level *= (end - 1 - i) / fadeOut;
        const l = left[index], r = right ? right[index] : l;
        if (sums.length === 1) sums[0][i - base] += (l + r) * 0.5 * level;
        else {
            sums[0][i - base] += l * level;
            sums[1][i - base] += r * level;
        }
        if (++index === left.length) index = offset;
    }
}

/** Render a finite PCM timeline synchronously without modifying the inputs. */
export function mixAudio(tracks: readonly AudioMixTrack[], options: AudioMixOptions = {}): MixedAudio {
    if (!Array.isArray(tracks) || !tracks.length) throw new TypeError('Expected at least one audio track');
    const sampleRate = tracks[0].source.sampleRate;
    if (sampleRate !== 48000 && sampleRate !== 44100) throw new RangeError('Expected sampleRate 44100 or 48000');
    const {durationUs, clipping = 'clamp', maxPcmBytes = 256 * 1024 * 1024} = options;
    if (clipping !== 'clamp' && clipping !== 'error') throw new TypeError('Invalid clipping policy');
    if (!Number.isSafeInteger(maxPcmBytes) || maxPcmBytes < 1) throw new RangeError('Invalid maxPcmBytes');
    const limit = durationUs === undefined ? undefined : samples(durationUs, sampleRate, 'durationUs', true);
    const plan = Array.from(tracks, track => prepareTrack(track, sampleRate, limit));
    const count = options.numberOfChannels ?? (plan.some(t => t.channels.length === 2) ? 2 : 1);
    if (count !== 1 && count !== 2) throw new RangeError('Expected numberOfChannels 1 or 2');
    const length = limit ?? plan.reduce((last, t) => Math.max(last, t.end), 0);
    if (length * count * 4 > maxPcmBytes) throw new RangeError('maxPcmBytes exceeded');

    // Validate reused sources only once, including muted and trimmed samples.
    const checked = new Set<Float32Array>();
    for (const track of plan) for (const plane of track.channels) {
        if (checked.has(plane)) continue;
        for (let i = 0; i < plane.length; i++) {
            if (!(plane[i] >= -1 && plane[i] <= 1)) throw new RangeError('PCM samples must be finite in [-1, 1]');
        }
        checked.add(plane);
    }

    // Accumulate in double precision, retaining just one block before the final clamp.
    const channels = Array.from({length: count}, () => new Float32Array(length));
    const blockSize = Math.min(4096, length);
    const sums = channels.map(() => new Float64Array(blockSize));
    plan.sort((a, b) => a.start - b.start);
    const active: typeof plan = [];
    let next = 0, peak = 0, clippedSamples = 0;
    for (let base = 0; base < length; base += blockSize) {
        const stop = Math.min(base + blockSize, length);
        for (const sum of sums) sum.fill(0);
        while (next < plan.length && plan[next].start < stop) active.push(plan[next++]);
        let retained = 0;
        for (const track of active) {
            addTrack(track, sums, base, stop);
            if (track.end > stop) active[retained++] = track;
        }
        active.length = retained;
        for (let c = 0; c < count; c++) {
            for (let i = 0; i < stop - base; i++) {
                const value = sums[c][i];
                if (!Number.isFinite(value)) throw new RangeError('PCM mix overflow');
                peak = Math.max(peak, Math.abs(value));
                if (Math.abs(value) > 1) {
                    if (clipping === 'error') throw new RangeError('PCM mix exceeds full scale');
                    clippedSamples++;
                }
                channels[c][base + i] = Math.max(-1, Math.min(1, value));
            }
        }
    }
    return Object.freeze({sampleRate, channels: Object.freeze(channels), numberOfChannels: count,
        presentationSamples: length, durationUs: Math.round(length * 1_000_000 / sampleRate), peak, clippedSamples});
}
