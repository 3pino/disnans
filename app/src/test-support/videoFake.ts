// Stand-ins for WebCodecs decoding and the 2D canvas of jsdom (tests only)
import { vi } from 'vitest';
import type { DecodeEnv, DecodedFrame, DecoderLike, DecoderSettings } from '../lib/call/screen/videoDecode';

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
