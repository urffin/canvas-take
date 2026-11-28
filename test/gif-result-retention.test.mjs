import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

test('finished and disposed GIF exporters release the returned Blob', () => {
    const fixture = fileURLToPath(new URL('./fixtures/gif-result-gc.mjs', import.meta.url));
    const output = execFileSync(process.execPath, ['--expose-gc', fixture], { encoding: 'utf8', timeout: 30000 });
    assert.match(output, /9 Blob results collected with the terminal exporters held/);
});
