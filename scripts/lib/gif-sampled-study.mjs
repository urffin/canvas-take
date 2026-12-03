export const modes = ['per-frame-sync', 'sampled-sync', 'reference', 'sampled-worker', 'per-frame-worker'];
export const sampled = ['sampled-sync', 'sampled-worker'];
export const long = { label: 'long-scene-cut', scene: 'scene-cut', width: 640, height: 360, count: 96 };
export const clips = [
    ...['flat-text', 'moving-gradient', 'scene-cut', 'same-blue'].map(scene => ({
        label: scene, scene, width: 320, height: 180, count: 16
    })),
    long
];
export const accents = [[242, 245, 249], [98, 212, 185], [173, 194, 215], [249, 218, 112]];
export const sampleBytes = 65536;
export const ordered = (list, round) => round % 2 ? [...list].reverse() : list;

export function studySettings(quick) {
    return { timings: quick ? 1 : 5, memory: quick ? 1 : 3, cancels: quick ? 1 : 7, cycles: quick ? 1 : 6 };
}
