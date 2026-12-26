// Stand-ins for WebCodecs and the 2D canvas of jsdom (tests only)
import { vi } from 'vitest';
import type { DecodeEnv, DecodedFrame, DecoderLike, DecoderSettings } from '../lib/call/screen/videoDecode';
import type { EncodeEnv, EncoderLike, EncoderSettings } from '../lib/call/screen/videoEncode';

export type FakeEncoding = {
  env: EncodeEnv;
  /** ok: every frame comes out. silent: nothing comes out. error: the encoder reports an error */
  mode: 'ok' | 'silent' | 'error';
  configs: EncoderSettings[];
  /** Whether each encoded frame was a key frame */
  keys: boolean[];
  closed: number;
  /** The bytes of each frame (3 when not set) */
  bytes?: (config: EncoderSettings, key: boolean) => number;
};

export function fakeEncoding(): FakeEncoding {
  const fake: FakeEncoding = {
    mode: 'ok', configs: [], keys: [], closed: 0,
    env: {
      supported: async () => true,
      encoder(init) {
        let settings: EncoderSettings;
        const encoder: EncoderLike = {
          encodeQueueSize: 0,
          configure: (config) => { settings = config; fake.configs.push(config); },
          encode(_frame, { keyFrame }) {
            const mode = fake.mode;
            if (mode === 'silent') return;
            queueMicrotask(() => {
              if (mode === 'error') { init.error(new Error('broken')); return; }
              fake.keys.push(keyFrame);
              init.output(
                { type: keyFrame ? 'key' : 'delta', byteLength: fake.bytes?.(settings, keyFrame) ?? 3, copyTo: (to) => to.set([1, 2, 3]) },
                keyFrame ? { decoderConfig: { colorSpace: { matrix: 'smpte170m' } } } : undefined,
              );
            });
          },
          close: () => { fake.closed++; },
        };
        return encoder;
      },
      frame: () => ({ close: () => {} }),
    },
  };
  return fake;
}

export type FakeDecoding = {
  env: DecodeEnv;
  /** ok: every chunk comes out at once. silent: nothing comes out. error: the decoder reports an error */
  mode: 'ok' | 'silent' | 'error';
  decoded: { type: 'key' | 'delta'; bytes: number }[];
  decoders: number;
  configs: DecoderSettings[];
  closed: number;
  frames: number;
};

/**
 * A chunk whose data is `WxH` is a key frame of that size. Like WebKitGTK 2.52, a decoder keeps giving out pictures
 * of the size of the first key frame it decoded
 */
export function fakeDecoding(width = 320, height = 180): FakeDecoding {
  const fake: FakeDecoding = {
    mode: 'ok', decoded: [], decoders: 0, configs: [], closed: 0, frames: 0,
    env: {
      decoder(init) {
        fake.decoders++;
        let size: { w: number; h: number } | null = null;
        const decoder: DecoderLike = {
          decodeQueueSize: 0,
          configure: (config) => { fake.configs.push(config); },
          decode(chunk) {
            const c = chunk as { type: 'key' | 'delta'; data: Uint8Array };
            fake.decoded.push({ type: c.type, bytes: c.data.length });
            if (fake.mode === 'error') init.error(new Error('broken'));
            if (fake.mode !== 'ok') return;
            fake.frames++;
            if (c.type === 'key' && !size) {
              const sized = c.data.length <= 16 ? /^(\d+)x(\d+)$/.exec(String.fromCharCode(...c.data)) : null;
              size = sized ? { w: Number(sized[1]), h: Number(sized[2]) } : { w: width, h: height };
            }
            init.output({ displayWidth: size?.w ?? width, displayHeight: size?.h ?? height, close: () => {} } as unknown as DecodedFrame);
          },
          close: () => { fake.closed++; },
        };
        return decoder;
      },
      chunk: (init) => init,
    },
  };
  return fake;
}

/** jsdom has no 2D canvas. Returns the drawImage calls */
export function fakeCanvas() {
  const drawImage = vi.fn();
  const context = { drawImage } as unknown as CanvasRenderingContext2D;
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as never);
  return drawImage;
}
