import type { AudioDecodeOptions } from '../audio.js';
import type { PreparedAudio } from '../video.js';

export function decodeWithFfmpeg(executable: string, data: ArrayBuffer, options: AudioDecodeOptions): Promise<PreparedAudio>;
