// Optional integration test. Pass a Python 3 executable as the first argument.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { Writable } from 'node:stream';
import { createFrameTimeline } from '@grundyjs/canvas-take/timeline';
import { writePngZip } from '@grundyjs/canvas-take/zip';
import { png, source } from '../test/fixtures/png-zip.mjs';

const directory = 'benchmark-results/zip-check';
await mkdir(directory, { recursive: true });
const count = 65535;
const image = png();
async function save(name, frames, options, zip64) {
    const file = directory + '/' + name + '.zip';
    const result = await writePngZip(frames, Writable.toWeb(createWriteStream(file)), options);
    assert.equal(result.zip64, zip64);
    assert.equal(result.bytesWritten, (await stat(file)).size);
    console.log(name, result);
}
async function* timed() {
    for (const time of createFrameTimeline({ fps: 24000 / 1001, frameCount: 24 })) {
        yield { ...time, width: 1, height: 1, blob: png(time.index + 1) };
    }
}
await save('timed', timed(), { includeTimeline: true, expectedFrames: 24 }, false);
await save('many', source(count, image), { expectedFrames: count }, true);
execFileSync(process.argv[2] ?? 'python3', ['-c', `
import base64, json, zipfile, zlib
from pathlib import Path
directory = Path("benchmark-results/zip-check")
with zipfile.ZipFile(directory / "timed.zip") as archive:
    assert archive.testzip() is None
    data = json.loads(archive.read("timeline.json"))
    assert data["durationUs"] == 1001000 and len(data["frames"]) == 24
    for i, frame in enumerate(data["frames"]):
        name = f"frame-{i:06}.png"
        assert frame["name"] == name and frame["index"] == i
        assert frame["timestampUs"] == (i * 1001000 + 12) // 24
        assert frame["durationUs"] + frame["timestampUs"] == ((i+1) * 1001000 + 12) // 24
        payload = archive.read(name)
        assert payload[37:41] == b"IDAT"
        size = int.from_bytes(payload[33:37], "big")
        assert zlib.decompress(payload[41:41+size]) == bytes([0, 255, 0, 0, i+1])
with zipfile.ZipFile(directory / "many.zip") as archive:
    expected = base64.b64decode("${Buffer.from(await image.arrayBuffer()).toString('base64')}")
    assert len(archive.filelist) == ${count}
    for i, entry in enumerate(archive.filelist):
        assert entry.filename == f"frame-{i:06}.png"
        assert entry.compress_type == zipfile.ZIP_STORED
        assert archive.read(entry) == expected
print("Python zipfile verified all entries, CRCs, timing and RGBA")
`], { stdio: 'inherit' });
