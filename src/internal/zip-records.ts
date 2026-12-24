// Single-disk STORE records. Names are generated ASCII, so lengths are byte counts.
const U16 = 0xffff;
const U32 = 0xffffffff;
const encoder = new TextEncoder();

export interface ZipEntry {
    offset: number;
    size: number;
    crc: number;
}

export function headerLength(name: string, size: number, offset: number, central: boolean) {
    const wideFields = (size >= U32 ? 16 : 0) + (central && offset >= U32 ? 8 : 0);
    return (central ? 46 : 30) + name.length + (wideFields ? 4 + wideFields : 0);
}

export function fileHeader(name: string, { size, offset, crc }: ZipEntry, central: boolean) {
    const bytes = new Uint8Array(headerLength(name, size, offset, central));
    const view = new DataView(bytes.buffer);
    const start = central ? 46 : 30;
    const extra = bytes.length - start - name.length;
    const version = extra ? 45 : 20;
    const base = central ? 2 : 0;
    view.setUint32(0, central ? 0x02014b50 : 0x04034b50, true);
    if (central) {
        view.setUint16(4, version, true);
        view.setUint32(42, Math.min(offset, U32), true);
    }
    view.setUint16(base + 4, version, true);
    // Flags, compression method and time are zero. DOS date = 1980-01-01.
    view.setUint16(base + 12, 0x21, true);
    view.setUint32(base + 14, crc, true);
    view.setUint32(base + 18, Math.min(size, U32), true);
    view.setUint32(base + 22, Math.min(size, U32), true);
    view.setUint16(base + 26, name.length, true);
    view.setUint16(base + 28, extra, true);
    bytes.set(encoder.encode(name), start);
    if (extra) {
        let p = start + name.length;
        view.setUint16(p, 1, true);
        view.setUint16(p + 2, extra - 4, true);
        p += 4;
        if (size >= U32) {
            view.setBigUint64(p, BigInt(size), true);
            view.setBigUint64(p + 8, BigInt(size), true);
            p += 16;
        }
        if (central && offset >= U32) view.setBigUint64(p, BigInt(offset), true);
    }
    return bytes;
}

export function directoryPlan(count: number, offset: number, size: number) {
    const zip64 = count >= U16 || offset >= U32 || size >= U32;
    const total = offset + size + (zip64 ? 98 : 22);
    if (!Number.isSafeInteger(total)) throw new RangeError('Unsafe ZIP size');
    return { count, offset, size, zip64, total };
}

export function endRecords({ count, offset, size, zip64 }: ReturnType<typeof directoryPlan>) {
    const bytes = new Uint8Array(zip64 ? 98 : 22);
    const view = new DataView(bytes.buffer);
    if (zip64) {
        view.setUint32(0, 0x06064b50, true);
        view.setBigUint64(4, 44n, true);
        view.setUint16(12, 45, true);
        view.setUint16(14, 45, true);
        view.setBigUint64(24, BigInt(count), true);
        view.setBigUint64(32, BigInt(count), true);
        view.setBigUint64(40, BigInt(size), true);
        view.setBigUint64(48, BigInt(offset), true);
        view.setUint32(56, 0x07064b50, true);
        view.setBigUint64(64, BigInt(offset + size), true);
        view.setUint32(72, 1, true);
    }
    const p = bytes.length - 22;
    view.setUint32(p, 0x06054b50, true);
    view.setUint16(p + 8, Math.min(count, U16), true);
    view.setUint16(p + 10, Math.min(count, U16), true);
    view.setUint32(p + 12, Math.min(size, U32), true);
    view.setUint32(p + 16, Math.min(offset, U32), true);
    return bytes;
}
