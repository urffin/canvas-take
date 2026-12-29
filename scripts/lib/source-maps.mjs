import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const name = version => `canvas-take-${version}-sourcemaps.tar.gz`;
const url = version => `https://github.com/urffin/canvas-take/releases/download/v${version}/${name(version)}`;

async function versionOf(root) {
    const { version } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    assert.match(version, /^\d+\.\d+\.\d+$/);
    return version;
}

export async function writeMapNotice() {
    const version = await versionOf('.');
    await writeFile('dist/SOURCE-MAPS.md', `# CanvasTake ${version} source maps and bundled sources

[Download the archive for this version](${url(version)})

The archive mirrors dist/ and includes the JavaScript sources embedded in
sourcesContent, including modified Mediabunny modules (MPL-2.0) and the AAC
wrapper. See mediabunny-LICENSE.txt, webm-PROVENANCE.md, aac-PROVENANCE.md
and internal/external-video-PROVENANCE.md for licenses and rebuild instructions.
Preserve the notices and corresponding source links when redistributing.

Extract at the package root. Use SHA256SUMS to check the JavaScript and maps
before attaching a map manually in your debugger. No maps are needed at runtime.
`);
    // npm publish rebuilds in both prepublishOnly and prepack. Fail closed if
    // either build diverges from the archive uploaded before publication.
    if (process.env.CANVASTAKE_RELEASE_MAPS) {
        const archive = process.env.CANVASTAKE_RELEASE_MAPS;
        const { sums } = await inventory('.', version);
        assert.equal(execFileSync('tar', ['-xOzf', archive, 'SHA256SUMS'], { encoding: 'utf8' }), sums,
            'Published maps do not match this build');
    }
}

async function inventory(root, version) {
    const entries = (await readdir(join(root, 'dist'), { recursive: true }))
        .map(file => 'dist/' + file.replaceAll('\\', '/')).sort();
    const maps = entries.filter(file => file.endsWith('.js.map'));
    for (const file of ['video-mp4', 'video-m4a', 'video-webm', 'video-aac-worker', 'apng-worker-runtime',
        'webp-worker-runtime', 'internal/video-external-mp4', 'internal/video-external-webm',
        'internal/video-external-target', 'internal/apng-batch', 'internal/apng-worker-runtime',
        'internal/webp-worker-runtime']) {
        assert.ok(maps.includes('dist/' + file + '.js.map'), 'Missing map for ' + file);
    }
    for (const file of entries.filter(path => path.startsWith('dist/video-container-') && path.endsWith('.js'))) {
        assert.ok(maps.includes(file + '.map'), 'Missing shared map for ' + file);
    }
    const shared = [];
    let sums = '';
    for (const mapPath of maps) {
        assert.match(mapPath, /^dist\/(?:internal\/)?[\w-]+\.js\.map$/);
        const jsPath = mapPath.slice(0, -4);
        const js = await readFile(join(root, jsPath));
        const bytes = await readFile(join(root, mapPath));
        const map = JSON.parse(bytes);
        assert.equal(map.version, 3);
        assert.ok(map.sources.every(path => !/^(?:[\w-]+:)?(?:[A-Za-z]:)?[\\/]/.test(path)),
            'Absolute build path in ' + mapPath);
        assert.equal(map.sources.length, map.sourcesContent.length);
        assert.ok(map.sourcesContent.every(source => typeof source === 'string' && source.length));
        assert.doesNotMatch(js.toString(), /\/\/[#@]\s*sourceMappingURL=/);
        if (mapPath.startsWith('dist/video-container-')) shared.push(...map.sourcesContent);
        sums += `${sha(js)}  ${jsPath}\n${sha(bytes)}  ${mapPath}\n`;
    }
    assert.ok(shared.some(source => source.includes('canvastakeDiscardPaddingNs')), 'Missing modified WebM source');
    assert.ok(shared.some(source => source.includes('await connectedTrack.output._muxer.onTrackClose')), 'Missing modified MediaSource');
    return { maps, sums, filename: name(version) };
}

export async function createMapArchive(root, directory) {
    const version = await versionOf(root);
    const { maps, sums, filename } = await inventory(root, version);
    await mkdir(directory, { recursive: true });
    const archive = resolve(directory, filename);
    await writeFile(join(directory, 'SHA256SUMS'), sums);
    execFileSync('tar', ['-czf', archive, ...maps, '-C', resolve(directory), 'SHA256SUMS'], { cwd: root });
    const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
    assert.deepEqual(entries.sort(), [...maps, 'SHA256SUMS'].sort());
    return { archive, maps, sums };
}

export async function verifyMapArchive(root, installed, workspace) {
    const { archive, maps, sums } = await createMapArchive(root, join(workspace, 'assets'));
    const extracted = join(workspace, 'unpacked-maps');
    await mkdir(extracted);
    execFileSync('tar', ['-xzf', archive, '-C', extracted]);
    assert.equal(await readFile(join(extracted, 'SHA256SUMS'), 'utf8'), sums);
    for (const line of sums.trim().split('\n')) {
        const [digest, file] = line.split('  ');
        const source = file.endsWith('.map') ? extracted : installed;
        assert.equal(sha(await readFile(join(source, file))), digest, file);
    }
    const notice = await readFile(join(installed, 'dist/SOURCE-MAPS.md'), 'utf8');
    assert.ok(notice.includes(url(await versionOf(installed))));
    console.log(`Matched ${maps.length} release maps to installed JavaScript`);
}
