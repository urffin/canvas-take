import {spawn} from 'node:child_process';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {aacPresentationLimit} from './m4a-layout.js';

const headerBudget = 65536;

// Only parse the float WAVE stream produced by the command below. Its data
// size is unspecified on a pipe, so use the byte count at successful EOF.
function unpack(bytes, {sampleRate, maxPcmBytes}, limit) {
    let channels;
    for (let p = 12; p + 8 <= bytes.length && p < headerBudget;) {
        const name = bytes.toString('latin1', p, p + 4);
        const size = bytes.readUInt32LE(p + 4);
        p += 8;
        if (name === 'fmt ' && size >= 16 && p + size <= bytes.length) {
            const tag = bytes.readUInt16LE(p);
            const format = tag === 0xfffe && size >= 40 ? bytes.readUInt16LE(p + 24) : tag;
            if (format !== 3 || bytes.readUInt16LE(p + 14) !== 32 || bytes.readUInt32LE(p + 4) !== sampleRate) break;
            channels = bytes.readUInt16LE(p + 2);
            if (channels !== 1 && channels !== 2) throw new DOMException('Expected mono or stereo audio', 'NotSupportedError');
        }
        if (name === 'data' && channels) {
            const decoded = (bytes.length - p) / (4 * channels);
            if (!Number.isInteger(decoded) || !decoded) break;
            const length = Math.min(decoded, limit ?? decoded);
            if (length * channels * 4 > maxPcmBytes) throw new RangeError('maxPcmBytes exceeded');
            const planes = Array.from({length: channels}, () => new Float32Array(length));
            for (let i = 0; i < length; i++) {
                for (const plane of planes) {
                    plane[i] = bytes.readFloatLE(p);
                    p += 4;
                }
            }
            return {sampleRate, channels: planes};
        }
        p += size + (size % 2);
    }
    throw new DOMException('Missing or invalid FFmpeg PCM output', 'EncodingError');
}

function run(executable, path, {sampleRate, maxPcmBytes, signal}) {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const child = spawn(executable, [
            '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file',
            '-format_whitelist', 'wav,mp3,mov,mp4,m4a,3gp,3g2,mj2,ogg,matroska,webm',
            '-i', path, '-map', '0:a:0', '-ar', String(sampleRate),
            '-c:a', 'pcm_f32le', '-fflags', '+bitexact', '-f', 'wav', 'pipe:1'
        ], {stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true});
        const chunks = [];
        let total = 0, message = '', failure;
        function stop(error) {
            if (failure) return;
            failure = error;
            child.kill('SIGKILL');
        }
        const abort = () => stop(signal.reason);
        signal?.addEventListener('abort', abort, {once: true});
        child.on('error', error => {
            failure ??= error.code === 'ENOENT'
                ? new DOMException('FFmpeg not found. Install FFmpeg or supply a decoder.', 'NotSupportedError')
                : error;
        });
        child.stderr.on('error', stop);
        child.stdout.on('error', stop);
        child.stderr.on('data', chunk => {
            if (message.length < 2048) message += chunk.toString().slice(0, 2048 - message.length);
        });
        child.stdout.on('data', chunk => {
            if (failure) return;
            total += chunk.length;
            if (total - headerBudget > maxPcmBytes) stop(new RangeError('maxPcmBytes exceeded'));
            else chunks.push(chunk);
        });
        child.once('close', code => {
            signal?.removeEventListener('abort', abort);
            if (signal?.aborted) reject(signal.reason);
            else if (failure) reject(failure);
            else if (code !== 0) reject(new DOMException(message.trim() || 'FFmpeg could not decode audio', 'EncodingError'));
            else {
                try { resolve(Buffer.concat(chunks, total)); }
                catch (error) { reject(error); }
            }
        });
    });
}

export async function decodeWithFfmpeg(executable, data, options) {
    // M4A files with the index after the packets need seekable input.
    const directory = await mkdtemp(join(tmpdir(), 'canvastake-audio-'));
    const path = join(directory, 'input');
    try {
        options.signal?.throwIfAborted();
        await writeFile(path, new Uint8Array(data), {flag: 'wx', mode: 0o600, signal: options.signal});
        const bytes = await run(executable, path, options);
        return unpack(bytes, options, aacPresentationLimit(data, options.sampleRate));
    } catch (error) {
        options.signal?.throwIfAborted();
        throw error;
    } finally {
        await rm(directory, {recursive: true, force: true});
    }
}
