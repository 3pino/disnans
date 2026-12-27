// The WebCodecs encoder wrapper, with a stand-in encoder
import { describe, expect, it, vi } from 'vitest';
import { VideoOutgoing, encoderSettings, evenSize, probeEncodersByCost, type EncodeEnv, type EncoderSettings } from './videoEncode';

/** An encoder whose frames have the size `frameBytes` says for the configuration */
function encoderOf(frameBytes: (config: EncoderSettings) => number) {
  const configs: EncoderSettings[] = [];
  const env: EncodeEnv = {
    supported: async () => true,
    encoder(init) {
      let config: EncoderSettings;
      let first = true;
      return {
        encodeQueueSize: 0,
        configure: (c) => { config = c; configs.push(c); },
        encode: (_frame, { keyFrame }) => {
          const size = Math.round(frameBytes(config));
          init.output({ type: keyFrame || first ? 'key' : 'delta', byteLength: size, copyTo: () => {} });
          first = false;
        },
        close: () => {},
      };
    },
    frame: () => ({ close: () => {} }),
  };
  return { env, configs };
}

function run(env: EncodeEnv, fps: number, seconds: number, perFrameBitrate = true) {
  let now = 0;
  const sizes: number[] = [];
  const outgoing = new VideoOutgoing({ env, now: () => now, onPacket: (data) => sizes.push(data.length), onFail: vi.fn(), perFrameBitrate });
  const target = encoderSettings('vp9', 1280, 720, 1_500_000, fps, 'camera');
  for (let i = 0; i < seconds * fps; i++, now += 1000 / fps) outgoing.encode({} as CanvasImageSource, 'vp9', target, false);
  return sizes;
}

describe('VideoOutgoing', () => {
  it.each([5, 20])('leaves an encoder that follows the bitrate alone (%i fps)', (fps) => {
    const { env, configs } = encoderOf((c) => (c.bitrate / 8 / c.framerate) * 1.3);
    run(env, fps, 20);
    expect(configs).toHaveLength(1);
    expect(configs[0].bitrate).toBe(1_500_000);
  });

  it.each([5, 20])('asks an encoder that reads the bitrate per frame for less (%i fps)', (fps) => {
    const { env, configs } = encoderOf((c) => c.bitrate / 8);
    const sizes = run(env, fps, 20);
    expect(configs.at(-1)!.bitrate).toBeCloseTo(1_500_000 / fps, -2);
    // What goes out is now what was wanted
    expect(sizes.at(-1)).toBeCloseTo(1_500_000 / 8 / fps, -1);
  });

  it('never asks for less than what reading it per frame needs (1 / fps)', () => {
    const { env, configs } = encoderOf(() => 10_000_000);
    run(env, 20, 30);
    expect(configs.at(-1)!.bitrate).toBe(75_000);
  });

  it('keeps the target where the bitrate is per second (Chromium), also over hard pictures', () => {
    const { env, configs } = encoderOf(() => 10_000_000);
    run(env, 20, 30, false);
    expect(configs).toHaveLength(1);
    expect(configs[0].bitrate).toBe(1_500_000);
  });
});

describe('probeEncodersByCost (Android camera)', () => {
  const order = async (hardware: string[]) => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    const { env } = encoderOf(() => 1000);
    env.supported = async (c) => c.hardwareAcceleration !== 'prefer-hardware' || hardware.includes(c.codec);
    const codecs = await probeEncodersByCost(env);
    vi.unstubAllGlobals();
    return codecs;
  };

  it('puts hardware first, and VP8 before VP9 in software', async () => {
    expect(await order(['vp09.00.40.08', 'vp8'])).toEqual(['vp9', 'vp8']);
    expect(await order(['vp8'])).toEqual(['vp8', 'vp9']);
    expect(await order(['vp09.00.40.08'])).toEqual(['vp9', 'vp8']);
    expect(await order([])).toEqual(['vp8', 'vp9']);
  });
});

describe('evenSize', () => {
  it('makes both sides even', () => {
    expect(evenSize({ w: 1281, h: 721 })).toEqual({ w: 1280, h: 720 });
    expect(evenSize({ w: 1, h: 1 })).toEqual({ w: 2, h: 2 });
  });
});
