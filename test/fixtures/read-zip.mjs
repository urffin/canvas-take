import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';

// Independent classic ZIP reader for the small STORE fixtures.
export function unpack(bytes) {
    const end = bytes.length - 22;
    assert.equal(bytes.readUInt32LE(end), 0x06054b50);
    const count = bytes.readUInt16LE(end + 10);
    let central = bytes.readUInt32LE(end + 16), local = 0;
    assert.equal(central + bytes.readUInt32LE(end + 12), end);
    const files = new Map();
    for (let i = 0; i < count; i++) {
        assert.equal(bytes.readUInt32LE(central), 0x02014b50);
        assert.equal(bytes.readUInt32LE(central + 42), local);
        assert.equal(bytes.readUInt32LE(local), 0x04034b50);
        assert.equal(bytes.readUInt32LE(local + 6), 0); // flags and method
        assert.equal(bytes.readUInt16LE(local + 12), 0x21);
        assert.deepEqual(bytes.subarray(local + 4, local + 30), bytes.subarray(central + 6, central + 32));
        const length = bytes.readUInt16LE(local + 26);
        const size = bytes.readUInt32LE(local + 18);
        assert.equal(bytes.readUInt32LE(local + 22), size);
        const start = local + 30 + length;
        const name = bytes.toString('ascii', local + 30, start);
        assert.equal(bytes.toString('ascii', central + 46, central + 46 + length), name);
        const image = bytes.subarray(start, start + size);
        assert.equal(crc32(image), bytes.readUInt32LE(local + 14));
        assert.ok(!files.has(name));
        files.set(name, image);
        local = start + size;
        central += 46 + length;
    }
    assert.equal(central, end);
    assert.equal(local, bytes.readUInt32LE(end + 16));
    return files;
}
