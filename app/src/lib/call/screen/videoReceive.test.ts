// @vitest-environment jsdom
// Receiving video: the receiver and the share state, with a fake call and a fake decoder.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenReceiver, LINK_RETRY_MS, SCREEN_FRAME, SCREEN_STATE, VIDEO_RETRY_AFTER_MS } from './receiver.svelte';
import { ScreenShareStore } from './store.svelte';
import { SCREEN_KEY, SCREEN_VIDEO, splitVideo, type VideoCodec } from './video';
import { probeDecoders, webDecodeEnv } from './videoDecode';
import { fakeCanvas, fakeDecoding } from '../../../test-support/videoFake';
import type { ScreenCallPort, ScreenCapturePort } from './types';

let drawImage: ReturnType<typeof fakeCanvas>;
beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  drawImage = fakeCanvas();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const video = (q: number, key = false, f = 1000 + q) => splitVideo({ f, q, key, codec: 'vp9' }, btoa(`frame-${q}`));

function make() {
  const call: ScreenCallPort = {
    joined: true, listed: true, myPeer: 'self', bufferedAmount: 0,
    participants: [{ peer: 'a', userId: 'ua', self: false }], emit: vi.fn(),
  };
  const decoding = fakeDecoding();
  const requestKey = vi.fn();
  const changed = vi.fn();
  const receiver = new ScreenReceiver(call, () => Date.now(), { env: decoding.env, requestKey, changed });
  receiver.setSupported(['vp9', 'vp8']);
  receiver.setWatching(true);
  const send = (name: string, payload: unknown) => receiver.event(name, { peer: 'a', userId: 'ua', payload });
  const sendVideo = (q: number, key = false, f = 1000 + q) => video(q, key, f).forEach((c) => send(SCREEN_VIDEO, c));
  const sharer = () => receiver.sharers[0]!;
  return { receiver, decoding, requestKey, changed, send, sendVideo, sharer };
}

describe('showing video', () => {
  it('draws the frames into the surface of the sharer', () => {
    const h = make();
    h.sendVideo(0, true);
    expect(h.sharer().video?.canvas?.width).toBe(320);
    expect(h.sharer().dataUrl).toBeNull();
    const surface = h.sharer().video!;
    const view = vi.fn();
    surface.subscribe(view);
    h.sendVideo(1);
    expect(h.sharer().video).toBe(surface);
    expect(view).toHaveBeenCalledTimes(2);
    expect(drawImage).toHaveBeenCalledTimes(2);
    expect(h.decoding.decoded.map((d) => d.type)).toEqual(['key', 'delta']);
    expect(h.requestKey).not.toHaveBeenCalled();
  });

  it('tells the decoder the color space the sender encoded with', () => {
    const h = make();
    const key = (q: number, matrix?: 'smpte170m' | 'bt709') =>
      splitVideo({ f: 1000 + q, q, key: true, codec: 'vp9', matrix }, btoa('k')).forEach((c) => h.send(SCREEN_VIDEO, c));
    key(0, 'smpte170m');
    h.sendVideo(1);
    key(2, 'smpte170m');
    const bt601 = { codec: 'vp09.00.40.08', optimizeForLatency: true, colorSpace: { primaries: 'smpte170m', transfer: 'smpte170m', matrix: 'smpte170m', fullRange: false } };
    // One decoder for each key frame
    expect(h.decoding.configs).toEqual([bt601, bt601]);
    key(3, 'bt709');
    key(4);
    expect(h.decoding.configs.map((c) => c.colorSpace?.matrix)).toEqual(['smpte170m', 'smpte170m', 'bt709', undefined]);
    expect(h.decoding.decoded).toHaveLength(5);
  });

  it('draws the picture at its new size when the size changes during a share', () => {
    const h = make();
    const key = (q: number, size: string) =>
      splitVideo({ f: 1000 + q, q, key: true, codec: 'vp9' }, btoa(size)).forEach((c) => h.send(SCREEN_VIDEO, c));
    const size = () => [h.sharer().video!.canvas!.width, h.sharer().video!.canvas!.height];
    key(0, '1280x720');
    h.sendVideo(1);
    expect(size()).toEqual([1280, 720]);
    // A window that was resized
    key(2, '720x1280');
    expect(size()).toEqual([720, 1280]);
    h.sendVideo(3);
    expect(size()).toEqual([720, 1280]);
    key(4, '1920x1080');
    expect(size()).toEqual([1920, 1080]);
    expect(h.decoding.closed).toBe(2);
  });

  it('switches between images and video in the order they were sent', () => {
    const h = make();
    h.send(SCREEN_FRAME, { f: 500, i: 0, n: 1, d: '/9j/FIRST' });
    h.sendVideo(0, true);
    expect(h.sharer().video).toBeTruthy();
    expect(h.sharer().dataUrl).toBeNull();
    // An image sent before the video is out of date
    h.send(SCREEN_FRAME, { f: 900, i: 0, n: 1, d: '/9j/OLD' });
    expect(h.sharer().video).toBeTruthy();
    h.send(SCREEN_FRAME, { f: 2000, i: 0, n: 1, d: '/9j/NEW' });
    expect(h.sharer().video).toBeNull();
    expect(h.sharer().dataUrl).toBe('data:image/jpeg;base64,/9j/NEW');
    expect(h.decoding.closed).toBe(1);
    // A video frame older than the image is ignored, a newer key frame shows video again
    h.sendVideo(1, false, 1999);
    h.sendVideo(2, true, 2001);
    expect(h.sharer().video).toBeTruthy();
    expect(h.sharer().dataUrl).toBeNull();
  });

  it('a new viewer with no key frame asks for one and shows nothing broken', async () => {
    const h = make();
    h.sendVideo(7);
    expect(h.sharer().video).toBeFalsy();
    await run(250);
    expect(h.requestKey).toHaveBeenCalledWith('a');
    expect(h.decoding.decoded).toEqual([]);
    h.sendVideo(8, true);
    expect(h.sharer().video).toBeTruthy();
    await run(10_000);
    expect(h.requestKey).toHaveBeenCalledTimes(1);
    expect(h.changed).not.toHaveBeenCalled();
  });

  it('a lost frame is found from the sent number of screen.state and a key frame is asked for', async () => {
    const h = make();
    h.sendVideo(0, true);
    h.send(SCREEN_STATE, { on: true, source: 'screen', vq: 1 });
    await run(1300);
    expect(h.requestKey).toHaveBeenCalledTimes(1);
    h.sendVideo(2, true);
    await run(5000);
    expect(h.requestKey).toHaveBeenCalledTimes(1);
  });

  it.each<[string, 'silent' | 'error', boolean]>([
    ['the decoder reports an error', 'error', true],
    ['the decoder shows nothing', 'silent', true],
    ['no key frame ever arrives', 'silent', false],
  ])('falls back to images when %s', async (_name, mode, key) => {
    const h = make();
    h.decoding.mode = mode;
    h.sendVideo(0, key);
    for (let i = 0; i < 4; i++) {
      await run(2000);
      // The sharer is there: its state keeps coming
      h.send(SCREEN_STATE, { on: true });
    }
    expect(h.changed).toHaveBeenCalledTimes(1);
    expect(h.receiver.codecs()).toEqual([]);
    expect(h.receiver.missing()).toBe(true);
    // Video that keeps coming is not decoded, images are shown
    const before = h.decoding.decoded.length;
    h.sendVideo(3, true);
    expect(h.decoding.decoded.length).toBe(before);
    h.send(SCREEN_FRAME, { f: 2000, i: 0, n: 1, d: '/9j/IMG' });
    expect(h.sharer().dataUrl).toBe('data:image/jpeg;base64,/9j/IMG');
    // Video is tried again later
    await run(VIDEO_RETRY_AFTER_MS[0]);
    expect(h.receiver.codecs()).toEqual(['vp9', 'vp8']);
  });

  it('stays on images for the rest of the call after repeated failures, until the next call', async () => {
    const h = make();
    h.decoding.mode = 'error';
    for (let n = 0; n < 3; n++) {
      h.sendVideo(n, true, 1000 + n);
      await run(VIDEO_RETRY_AFTER_MS[1]);
    }
    await run(3_600_000);
    expect(h.receiver.codecs()).toEqual([]);
    h.receiver.clear();
    expect(h.receiver.codecs()).toEqual(['vp9', 'vp8']);
  });

  /** A key frame of two chunks */
  const bigKey = (q: number) => splitVideo({ f: 1000 + q, q, key: true, codec: 'vp9' }, btoa('a key frame sent in two'), 20);

  it('waits out a link that stops in the middle of a key frame, however often', async () => {
    const h = make();
    for (let n = 0; n < 4; n++) {
      const chunks = bigKey(2 * n);
      h.send(SCREEN_VIDEO, chunks[0]!);
      // Nothing arrives for 7 seconds, then everything sent meanwhile does, in order
      await run(7000);
      for (const c of chunks.slice(1)) h.send(SCREEN_VIDEO, c);
      h.send(SCREEN_STATE, { on: true, source: 'screen', vq: 2 * n });
      expect(h.sharer().video).toBeTruthy();
      await run(3000);
    }
    expect(h.changed).not.toHaveBeenCalled();
    expect(h.receiver.codecs()).toEqual(['vp9', 'vp8']);
    expect(h.decoding.decoded).toHaveLength(4);
  });

  it('falls back to images when chunks of the key frames keep being dropped, and never for the rest of the call', async () => {
    const h = make();
    let q = 0;
    const dropping = async () => {
      // Every key frame loses its second chunk; the frames after it arrive
      for (let i = 0; i < 40 && h.receiver.codecs().length; i++) {
        if (i % 5 === 0) h.send(SCREEN_VIDEO, bigKey(q++)[0]!);
        h.sendVideo(q++);
        await run(200);
      }
    };
    for (const wait of [VIDEO_RETRY_AFTER_MS[0], VIDEO_RETRY_AFTER_MS[1], LINK_RETRY_MS, LINK_RETRY_MS]) {
      await dropping();
      expect(h.receiver.codecs()).toEqual([]);
      await run(wait - 2000);
      expect(h.receiver.codecs()).toEqual([]);
      await run(2000);
      expect(h.receiver.codecs()).toEqual(['vp9', 'vp8']);
    }
    expect(h.changed).toHaveBeenCalledTimes(4);
  });

  it('gives up on nothing while the sharer sends nothing at all', async () => {
    const h = make();
    h.sendVideo(1);
    await run(60_000);
    expect(h.changed).not.toHaveBeenCalled();
  });

  it('does not decode while nobody looks, and asks for a key frame when looked at again', () => {
    const h = make();
    h.sendVideo(0, true);
    h.receiver.setWatching(false);
    expect(h.decoding.closed).toBe(1);
    h.sendVideo(1);
    expect(h.decoding.decoded).toHaveLength(1);
    expect(h.sharer().video).toBeTruthy();
    h.receiver.setWatching(true);
    expect(h.requestKey).toHaveBeenCalledTimes(1);
    h.sendVideo(2, true);
    expect(h.decoding.decoded).toHaveLength(2);
  });

  it('closes the decoder when the sharer stops, leaves, or changes the source', () => {
    const h = make();
    h.sendVideo(0, true);
    h.send(SCREEN_STATE, { on: true, source: 'camera' });
    expect(h.decoding.closed).toBe(1);
    expect(h.sharer().video).toBeNull();
    h.sendVideo(1, true);
    h.send(SCREEN_STATE, { on: false });
    expect(h.decoding.closed).toBe(2);
    expect(h.receiver.sharers).toEqual([]);
  });

  it('ignores video from a codec that was not announced', () => {
    const h = make();
    h.receiver.setSupported(['vp8']);
    h.sendVideo(0, true);
    expect(h.decoding.decoded).toEqual([]);
  });
});

describe('telling the sharers', () => {
  function store(decoders: () => Promise<VideoCodec[]>) {
    const emitted: { name: string; payload: unknown }[] = [];
    const call: ScreenCallPort = {
      joined: true, listed: true, myPeer: 'self', bufferedAmount: 0,
      participants: [{ peer: 'self', userId: 'u', self: true }, { peer: 'a', userId: 'ua', self: false }],
      emit: (name, payload) => { emitted.push({ name, payload }); },
    };
    const capture = { supported: false, supportsCallRelay: false } as unknown as ScreenCapturePort;
    const decoding = fakeDecoding();
    const s = new ScreenShareStore({
      call, capture, toast: vi.fn(), now: () => Date.now(), decoders, decodeEnv: decoding.env,
      settings: { value: { fps: 5, quality: 'p720', color: 'full' }, patch: vi.fn(), subscribe: () => () => {} },
      watchWindow: () => () => {},
    });
    s.onCallChange();
    const from = (name: string, payload: unknown) => s.onEvent(name, { peer: 'a', userId: 'ua', payload });
    const watches = () => emitted.filter((e) => e.name === 'screen.watch').map((e) => e.payload);
    return { s, emitted, from, watches, decoding };
  }

  it('screen.watch carries the codecs this device can decode', async () => {
    const h = store(async () => ['vp9', 'vp8']);
    h.from(SCREEN_STATE, { on: true });
    h.s.showVideo({ remote: true, local: false });
    await run(100);
    expect(h.watches().at(-1)).toEqual({ on: true, codecs: ['vp9', 'vp8'] });
    h.s.dispose();
  });

  it('does not decode on Android while the app is in the background, except in picture-in-picture', async () => {
    let pip = false;
    let visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility as DocumentVisibilityState);
    const setWatching = vi.fn(async () => {});
    const decoding = fakeDecoding();
    const call: ScreenCallPort = {
      joined: true, listed: true, myPeer: 'self', bufferedAmount: 0,
      participants: [{ peer: 'self', userId: 'u', self: true }, { peer: 'a', userId: 'ua', self: false }], emit: vi.fn(),
    };
    const s = new ScreenShareStore({
      call, capture: { supported: true, supportsCallRelay: true, setWatching } as unknown as ScreenCapturePort,
      toast: vi.fn(), now: () => Date.now(), decoders: async () => ['vp9'], decodeEnv: decoding.env, pipActive: () => pip,
      settings: { value: { fps: 5, quality: 'p720', color: 'full' }, patch: vi.fn(), subscribe: () => () => {} },
      watchWindow: () => () => {},
    });
    s.onCallChange();
    const from = (name: string, payload: unknown) => s.onEvent(name, { peer: 'a', userId: 'ua', payload });
    from(SCREEN_STATE, { on: true });
    s.showVideo({ remote: true, local: false });
    await run(100);
    const key = (q: number) => video(q, true).forEach((c) => from(SCREEN_VIDEO, c));
    const turn = async (to: string) => { visibility = to; document.dispatchEvent(new Event('visibilitychange')); await run(100); };
    key(0);
    expect(decoding.decoded).toHaveLength(1);
    await turn('hidden');
    key(1);
    expect(decoding.decoded).toHaveLength(1);
    pip = true;
    await turn('hidden');
    key(2);
    expect(decoding.decoded).toHaveLength(2);
    pip = false;
    await turn('visible');
    key(3);
    expect(decoding.decoded).toHaveLength(3);
    s.dispose();
  });

  it('without a decoder, screen.watch stays as before', async () => {
    const h = store(async () => []);
    h.from(SCREEN_STATE, { on: true });
    h.s.showVideo({ remote: true, local: false });
    await run(4000);
    expect(h.watches().every((p) => JSON.stringify(Object.keys(p as object)) === '["on"]')).toBe(true);
    h.s.dispose();
  });

  it('asks the sharer for a key frame, and withdraws the codecs right away when video fails', async () => {
    const h = store(async () => ['vp9']);
    h.from(SCREEN_STATE, { on: true });
    h.s.showVideo({ remote: true, local: false });
    await run(100);
    for (const c of video(3)) h.from(SCREEN_VIDEO, c);
    await run(300);
    expect(h.emitted.find((e) => e.name === SCREEN_KEY)?.payload).toEqual({ to: 'a' });
    h.decoding.mode = 'error';
    h.emitted.length = 0;
    for (const c of video(4, true)) h.from(SCREEN_VIDEO, c);
    expect(h.watches()).toEqual([{ on: true }]);
    expect(h.emitted.some((e) => e.name === 'screen.query')).toBe(true);
    h.s.dispose();
  });
});

describe('finding out what can be decoded', () => {
  it('reports nothing where WebCodecs is missing', async () => {
    expect(webDecodeEnv({})).toBeNull();
    expect(await probeDecoders({})).toEqual([]);
  });

  function scope(supported: (codec: string) => boolean, pixel: number[], behave: 'output' | 'error' = 'output') {
    vi.restoreAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage: () => {}, getImageData: () => ({ data: pixel }) })) as never);
    class Decoder {
      static async isConfigSupported(config: { codec: string }) { return { supported: supported(config.codec) }; }
      decodeQueueSize = 0;
      constructor(private init: { output: (f: unknown) => void; error: (e: unknown) => void }) {}
      configure() {}
      decode() { queueMicrotask(() => (behave === 'output' ? this.init.output({ close: () => {} }) : this.init.error(new Error('no')))); }
      async flush() {}
      close() {}
    }
    class Chunk { constructor(readonly init: unknown) {} }
    return { VideoDecoder: Decoder, EncodedVideoChunk: Chunk } as never;
  }

  it('keeps the codecs that decode the sample picture to the right color', async () => {
    expect(await probeDecoders(scope(() => true, [208, 16, 16, 255]))).toEqual(['vp9', 'vp8']);
    expect(await probeDecoders(scope((c) => c === 'vp8', [208, 16, 16, 255]))).toEqual(['vp8']);
    expect(await probeDecoders(scope(() => true, [0, 0, 0, 0]))).toEqual([]);
    expect(await probeDecoders(scope(() => true, [208, 16, 16, 255], 'error'))).toEqual([]);
  });
});
