import { GIFEncoder, quantize, applyPalette } from 'gifenc';
import type { GifEncoderFactory, GifFrameEncoder } from './gif.js';
import { applyBayerPalette } from './internal/gif-bayer.js';
import { activeGifDither } from './internal/gif-dither.js';
import { resolveGifencSettings } from './internal/gifenc-settings.js';
import { normalizeGifAccentColors } from './internal/gif-palette-sampling.js';
import { readGifPrivateOption, sampledPaletteCodecRequest, stablePaletteCodecRequest } from './internal/gif-palette-protocol.js';
import { createSampledGifCodec } from './internal/gif-sampled-codec.js';
import { createSampledGifencEncoder } from './internal/gif-sampled-encoder.js';

/** Build one color palette from selected frames of a replayable clip. */
export interface GifSampledPaletteOptions {
    readonly mode: 'sampled';
    /** Stable maps identical composited colors at the same coordinates consistently across frames. Default: 'default'. */
    readonly mapping?: 'default' | 'stable';
    readonly source: {
        /** Positive safe integer used to select up to four representative frame indices. */
        readonly frameCount: number;
        /** Return a canvas for immediate readback. Calls are sequential and can be cancelled. */
        readonly readFrame: (index: number, signal: AbortSignal) =>
            HTMLCanvasElement | OffscreenCanvas | Promise<HTMLCanvasElement | OffscreenCanvas>;
    };
    /** Exact RGB colors to reserve and match after composition. */
    readonly accentColors?: readonly (readonly [number, number, number])[];
}

export interface GifencOptions {
    /** Maximum colors per palette: 2..256. Default 256. */
    readonly maxColors?: number;
    /** high: RGB565 quantization; fast: RGB444. Default high. */
    readonly quality?: 'high' | 'fast';
    /** Optional ordered 4×4 Bayer dithering. Default none. */
    readonly dither?: 'none' | 'bayer-4x4';
    /** Use a shared palette for the clip. Omission or undefined uses per-frame palettes. */
    readonly palette?: GifSampledPaletteOptions | undefined;
}
/** Optional gifenc adapter. Import only when using this implementation. */
export function createGifencEncoder(options: GifencOptions = {}): GifEncoderFactory {
    const settings = resolveGifencSettings(options);
    const { maxColors, format, dither } = settings;
    const stableRequest = readGifPrivateOption(options, stablePaletteCodecRequest);
    const request = stableRequest ?? readGifPrivateOption(options, sampledPaletteCodecRequest);
    if (request) {
        const accents = normalizeGifAccentColors(request.value, maxColors);
        return ({ repeat }) => createSampledGifCodec(repeat, settings, accents, !!stableRequest).encoder;
    }
    const { palette } = options;
    if (palette !== undefined) return createSampledGifencEncoder(settings, palette);
    const mapPalette = dither === 'bayer-4x4' ? applyBayerPalette : applyPalette;
    return ({ repeat }) => {
        let encoder: ReturnType<typeof GIFEncoder> | undefined = GIFEncoder();
        const frameEncoder: GifFrameEncoder = {
            addFrame({ data, width, height, durationMs }) {
                if (!encoder) throw new Error('GIF encoder is disposed');
                const palette = quantize(data, maxColors, { format });
                const index = mapPalette(data, palette, format, width, height);
                encoder.writeFrame(index, width, height, { palette, delay: durationMs, repeat, dispose: 1 });
            },
            finish() {
                if (!encoder) throw new Error('GIF encoder is disposed');
                encoder.finish();
                const bytes = encoder.bytes();
                encoder = undefined;
                return bytes;
            },
            dispose() { encoder = undefined; }
        };
        if (dither === 'bayer-4x4') Object.defineProperty(frameEncoder, activeGifDither, { value: dither });
        return frameEncoder;
    };
}
