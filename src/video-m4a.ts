import {inspectLayout, requireFormat} from './internal/m4a-layout.js';
import { BufferSource, EncodedPacketSink, Input, MP4 } from 'mediabunny';
import type { AudioCopySource, EncoderContext } from './video.js';

export interface M4aImportOptions {
    readonly signal?: AbortSignal;
    /** Total input file size, including metadata. Checked before copying. */
    readonly maxInputBytes?: number;
}

/** Import a single continuous AAC-LC track. No decoding or audio encoder required. */
export async function importM4aAudio(file: Blob | ArrayBuffer | Uint8Array,
    { signal, maxInputBytes }: M4aImportOptions = {}): Promise<AudioCopySource> {
    signal?.throwIfAborted();
    if (!(file instanceof Blob || file instanceof ArrayBuffer || file instanceof Uint8Array)) {
        throw new TypeError('Expected M4A Blob, ArrayBuffer or Uint8Array');
    }
    const byteLength = file instanceof Blob ? file.size : file.byteLength;
    if (maxInputBytes !== undefined && (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1 || byteLength > maxInputBytes)) {
        throw new RangeError('Invalid or exceeded maxInputBytes');
    }
    const bytes = file instanceof Blob ? await file.arrayBuffer()
        : file instanceof ArrayBuffer ? file.slice(0) : new Uint8Array(file).buffer;
    signal?.throwIfAborted();
    const layout = inspectLayout(new DataView(bytes));
    const input = new Input({ formats: [MP4], source: new BufferSource(bytes) });
    try {
        const [track] = await input.getAudioTracks();
        requireFormat(track && await track.getCodec() === 'aac', 'AAC audio track required');
        const decoder = await track.getDecoderConfig();
        requireFormat(decoder?.codec === 'mp4a.40.2' && decoder.description, 'expected AAC-LC');
        const { sampleRate, numberOfChannels, description: asc } = decoder;
        const description = ArrayBuffer.isView(asc)
            ? new Uint8Array(asc.buffer, asc.byteOffset, asc.byteLength).slice() : new Uint8Array(asc).slice();
        requireFormat([44100, 48000].includes(sampleRate) && [1, 2].includes(numberOfChannels) &&
            await track.getTimeResolution() === sampleRate && description.length >= 2 &&
            description[0] >> 3 === 2 && (((description[0] & 7) << 1) | description[1] >> 7) === (sampleRate === 48000 ? 3 : 4) &&
            (description[1] & 127) === numberOfChannels << 3, 'expected 44.1/48 kHz mono/stereo AAC-LC');
        const packets: Uint8Array[] = [];
        const leading = layout.leading;
        let end = -leading, payload = 0;
        for await (const packet of new EncodedPacketSink(track).packets()) {
            signal?.throwIfAborted();
            const start = Math.round(packet.timestamp * sampleRate);
            const size = Math.round(packet.duration * sampleRate);
            payload += packet.data.length;
            requireFormat(packet.data.length && payload <= byteLength && packet.type === 'key' &&
                start === end && size > 0 && size <= 1024 && (size === 1024 || packets.length + 1 === layout.count),
                'invalid or discontinuous AAC packet');
            packets.push(packet.data);
            end += size;
            if (packets.length % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
        }
        signal?.throwIfAborted();
        requireFormat(packets.length === layout.count && end > 0, 'incomplete audio track');
        // A movie tick may be coarser than a sample. Prefer exact packet timing
        // for ordinary rounding, and preserve explicit edits within the last packet.
        if (layout.scale !== undefined) {
            const edited = layout.ticks * sampleRate / layout.scale;
            if (Math.abs(edited - end) >= sampleRate / layout.scale) {
                requireFormat(edited <= end && edited > end - 1024, 'edit extends beyond the final packet');
                end = Math.round(edited);
            }
        }
        const trailing = packets.length * 1024 - leading - end;
        requireFormat(end > 0 && trailing >= 0 && trailing < 1024, 'unsupported tail trim');
        return audioSource({ packets, description, sampleRate, numberOfChannels, byteLength, leading, trailing, end, payload });
    } finally {
        input.dispose();
    }
}

function audioSource({ packets, description, sampleRate, numberOfChannels, byteLength, leading, trailing, end, payload }: {
    packets: Uint8Array[]; description: Uint8Array; sampleRate: number; numberOfChannels: number;
    byteLength: number; leading: number; trailing: number; end: number; payload: number;
}): AudioCopySource {
    const us = (samples: number) => Math.sign(samples) * Number(
        (BigInt(Math.abs(samples)) * 1_000_000n + BigInt(sampleRate / 2)) / BigInt(sampleRate));
    const config = Object.freeze({ codec: 'mp4a.40.2', bitstreamFormat: 'aac', sampleRate, numberOfChannels,
        bitrate: Math.max(1, Math.round(payload * 8 * sampleRate / (packets.length * 1024))) });
    return Object.freeze({
        config, byteLength, durationUs: us(end), presentationSamples: end,
        create({ output, signal, maxPendingBytes }: EncoderContext) {
            let index = 0, closed = false, accepted = 0;
            function guard() {
                signal.throwIfAborted();
                if (closed) throw new Error('Audio copy reader closed');
            }
            return {
                async writeUntil(target: number) {
                    guard();
                    if (!Number.isSafeInteger(target) || target < accepted || target > end) throw new RangeError('Invalid audio copy target');
                    if (!index && target > 0) {
                        await output.write({ type: 'config', track: 'audio', config: { ...config, description: description.slice() } });
                    }
                    while (target > 0 && index < packets.length && index * 1024 - leading < target) {
                        guard();
                        const data = packets[index], start = index * 1024 - leading, timestampUs = us(start);
                        if (data.length + 64 > maxPendingBytes) throw new RangeError('AAC packet exceeds maxPendingBytes');
                        await output.write({ type: 'packet', packet: { track: 'audio', type: 'key', timestampUs,
                            decodeTimestampUs: timestampUs, durationUs: us(start + 1024) - timestampUs, data: data.slice() } });
                        if (++index % 256 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
                    }
                    accepted = target;
                },
                async flush() {
                    guard();
                    if (accepted !== end || index !== packets.length) throw new RangeError('Incomplete audio copy');
                    closed = true;
                    await output.write({ type: 'end', track: 'audio', presentationSamples: end,
                        leadingDiscardSamples: leading, trailingDiscardSamples: trailing });
                },
                dispose() { closed = true; }
            };
        }
    });
}
