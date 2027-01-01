export function requireFormat(ok: unknown, reason: string): asserts ok {
    if (!ok) throw new DOMException('M4A: ' + reason, 'NotSupportedError');
}

// The packet API applies only the first edit and does not expose its end.
// Reject layouts whose presentation cannot be inferred from packet times.
export function inspectLayout(file: DataView) {
    function box(parent: DataView, name: string, required = true) {
        let found: DataView | undefined;
        for (let p = 0; p < parent.byteLength;) {
            requireFormat(p + 8 <= parent.byteLength, 'truncated box');
            const length = parent.getUint32(p);
            const header = length === 1 ? 16 : 8;
            requireFormat(p + header <= parent.byteLength, 'truncated size');
            const size = length === 1 ? Number(parent.getBigUint64(p + 8)) : length || parent.byteLength - p;
            requireFormat(size >= header && p + size <= parent.byteLength, 'invalid box length');
            const type = String.fromCharCode(...new Uint8Array(parent.buffer, parent.byteOffset + p + 4, 4));
            if (type === name) {
                requireFormat(!found, 'multiple ' + name + ' boxes');
                found = new DataView(parent.buffer, parent.byteOffset + p + header, size - header);
            }
            p += size;
        }
        requireFormat(found || !required, 'missing ' + name);
        return found;
    }
    const movie = box(file, 'moov')!;
    requireFormat(!box(movie, 'mvex', false) && !box(file, 'moof', false), 'fragmented files are unsupported');
    const track = box(movie, 'trak')!;
    const media = box(track, 'mdia')!;
    const table = box(box(media, 'minf')!, 'stbl')!;
    const descriptions = box(table, 'stsd')!;
    requireFormat(descriptions.getUint32(4) === 1 && descriptions.getUint32(12) === 0x6d703461,
        'expected one unencrypted mp4a description');
    const count = box(table, 'stsz')!.getUint32(8);
    requireFormat(count > 0 && count <= file.byteLength, 'invalid packet count');
    const edits = box(track, 'edts', false);
    if (!edits) return { count, leading: 0 };
    const edit = box(edits, 'elst')!, version = edit.getUint8(0);
    requireFormat(version <= 1 && edit.getUint32(4) === 1, 'expected a single edit');
    const ticks = version ? Number(edit.getBigUint64(8)) : edit.getUint32(8);
    const leading = version ? Number(edit.getBigInt64(16)) : edit.getInt32(12);
    const header = box(movie, 'mvhd')!;
    const scale = header.getUint32(header.getUint8(0) === 1 ? 20 : 12);
    requireFormat(scale && Number.isSafeInteger(ticks) && ticks > 0 && Number.isSafeInteger(leading) &&
        leading >= 0 && edit.getUint32(version ? 24 : 16) === 65536, 'unsupported edit rate or interval');
    return { count, leading, ticks, scale, mediaHeader: () => box(media, 'mdhd')! };
}

// Older FFmpeg versions return a complete last AAC frame even when its
// presentation ends earlier. Only cap a single ordinary edited track whose
// media time, packet count and edit agree. Other files use decoder timing.
export function aacPresentationLimit(data: ArrayBuffer, outputRate: number): number | undefined {
    const file = new DataView(data);
    if (file.byteLength < 12 || file.getUint32(4) !== 0x66747970) return;
    try {
        const layout = inspectLayout(file);
        if (!layout.mediaHeader) return;
        const header = layout.mediaHeader();
        const version = header.getUint8(0);
        if (version > 1) return;
        const rate = header.getUint32(version ? 20 : 12);
        const duration = version ? Number(header.getBigUint64(24)) : header.getUint32(16);
        const end = duration - layout.leading;
        const padding = layout.count * 1024 - duration;
        if (![44100, 48000].includes(rate) || end <= 0 || padding < 0 || padding >= 1024) return;
        const edited = layout.ticks * rate / layout.scale;
        if (Math.abs(edited - end) >= rate / layout.scale) return;
        return Math.round(end * outputRate / rate);
    } catch {
        // A general decoder may support layouts outside the AAC copy profile.
        return;
    }
}
