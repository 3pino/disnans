// @vitest-environment jsdom
// Sending video: one store per participant, joined by a fake relay. No real media, codec or call.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenShareStore } from './store.svelte';
import type { ScreenCallPort, ScreenCaptureOptions, ScreenCapturePort, ScreenFrame, ScreenShareDeps } from './types';
import { VIDEO_MAX_CHUNKS, type VideoCodec, type VideoChunk } from './video';
import { CHUNK_CHARS } from './protocol';
import { FULL_SIZE_RETRY_MS, OVERSIZE_GIVE_UP } from './sender';
import { fakeDecoding, fakeEncoding } from '../../../test-support/videoFake';

const LATENCY_MS = 100;
/** The pixel value of the captured screen (change it to change the screen) */
let pixel = 100;

type Update = Parameters<ScreenCapturePort['update']>[0];

/** The Linux capture: it encodes by itself what `update` asks for */
class FakeLinuxCapture implements ScreenCapturePort {
  supported = true;
  supportsCallRelay = false;
  updates: Update[] = [];
  private options: ScreenCaptureOptions | null = null;
  private onFrame: ((f: ScreenFrame) => void) | null = null;
  private codec: VideoCodec | 'none' = 'none';
  private paused = false;
  private images = true;
  private held = false;
  private picture = 0;
  start = vi.fn(async (options: ScreenCaptureOptions, onFrame: (f: ScreenFrame) => void) => {
    this.options = options;
    this.onFrame = onFrame;
    this.image();
  });
  private image(): void {
    this.onFrame?.({ data: `/9j/${String(this.picture).padStart(8, '0')}`, mime: 'image/jpeg', width: 2, height: 2 });
  }
  /** The data of every encoded frame */
  data = 'QUJD';
  private video(key: boolean): void {
    if (this.codec === 'none' || this.paused || this.held) return;
    this.options?.onVideo?.({ data: this.data, key, codec: this.codec, matrix: 'bt709' });
  }
  update = vi.fn(async (patch: Update) => {
    this.updates.push(patch);
    const before = { codec: this.codec, images: this.images, paused: this.paused };
    this.codec = patch.videoCodec ?? this.codec;
    this.images = patch.images ?? this.images;
    this.paused = patch.paused ?? this.paused;
    this.held = patch.hold ?? this.held;
    if (this.images && !this.paused && (!before.images || before.paused)) this.image();
    if (this.codec !== before.codec) this.video(true);
    else if (patch.keyframe) this.video(true);
  });
  change(): void {
    this.picture++;
    if (this.images && !this.paused) this.image();
    this.video(false);
  }
  fail(): void {
    this.codec = 'none';
    this.options?.onVideoFailed?.();
  }
  stop = vi.fn(async () => {});
  snapshot = vi.fn();
}

type Peer = {
  id: string;
  store: ScreenShareStore;
  call: ScreenCallPort & { bufferedAmount: number };
  emitted: { name: string; payload: unknown }[];
  decoding: ReturnType<typeof fakeDecoding>;
};

let peers: Peer[] = [];
/** A participant that sends nothing (a version without screen.watch) */
let oldPeers: string[] = [];
/** What the relay drops on the way */
let lose: (name: string, payload: unknown) => boolean = () => false;

function join(id: string, deps: Partial<ScreenShareDeps> = {}): Peer {
  const emitted: Peer['emitted'] = [];
  const call = {
    joined: true, listed: true, myPeer: id, bufferedAmount: 0,
    get participants() {
      return [id, ...peers.map((p) => p.id).filter((p) => p !== id), ...oldPeers].map((peer) => ({ peer, userId: `u-${peer}`, self: peer === id }));
    },
    emit: (name: string, payload: unknown) => {
      emitted.push({ name, payload });
      if (lose(name, payload)) return;
      const copy = JSON.parse(JSON.stringify(payload));
      setTimeout(() => {
        for (const other of peers) if (other.id !== id) other.store.onEvent(name, { peer: id, userId: `u-${id}`, payload: copy });
      }, LATENCY_MS);
    },
  };
  const decoding = fakeDecoding();
  const store = new ScreenShareStore({
    call, toast: vi.fn(), now: () => Date.now(),
    capture: { supported: false, supportsCallRelay: false, stop: vi.fn(async () => {}), update: vi.fn(async () => {}), start: vi.fn(), snapshot: vi.fn() },
    decoders: async () => ['vp9', 'vp8'], decodeEnv: decoding.env, encodeEnv: null,
    settings: { value: { fps: 5, quality: 'p720' }, patch: vi.fn(), subscribe: () => () => {} },
    watchWindow: () => () => {},
    ...deps,
  });
  const peer = { id, store, call, emitted, decoding };
  peers.push(peer);
  for (const p of peers) p.store.onCallChange();
  return peer;
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const mark = (p: Peer) => p.emitted.length;
const named = (p: Peer, name: string, from = 0) => p.emitted.slice(from).filter((e) => e.name === name).map((e) => e.payload);
const videos = (p: Peer, from = 0) => named(p, 'screen.video', from) as VideoChunk[];
const images = (p: Peer, from = 0) => named(p, 'screen.frame', from);
const look = (p: Peer) => p.store.showVideo({ remote: true, local: false });

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  pixel = 100;
  peers = [];
  oldPeers = [];
  lose = () => false;
});
afterEach(() => {
  for (const p of peers) p.store.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Linux screen share', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({ drawImage() {} })) as never);
  });

  async function sharing(viewerCodecs: VideoCodec[][] = [['vp9', 'vp8']]) {
    const capture = new FakeLinuxCapture();
    const sharer = join('sharer', { capture });
    const viewers = viewerCodecs.map((codecs, i) => join(`viewer${i}`, { decoders: async () => codecs }));
    for (const v of viewers) look(v);
    await run(100);
    await sharer.store.toggleScreen();
    // Past the queries each participant repeats after joining, which also ask for a key frame
    await run(4000);
    return { sharer, capture, viewers };
  }

  it('sends video once every participant says it can decode it', async () => {
    const { sharer, capture, viewers } = await sharing();
    // The first picture went out as an image, before the viewer had answered
    expect(images(sharer).length).toBeGreaterThan(0);
    expect(videos(sharer)[0]).toMatchObject({ k: 1, c: 'vp9', m: 'bt709' });
    const from = mark(sharer);
    capture.change();
    await run(4000);
    expect(videos(sharer, from).map((v) => v.k)).toEqual([0]);
    expect(images(sharer, from)).toEqual([]);
    expect(viewers[0].store.sharers[0].video).toBeTruthy();
    // Nobody shows the own preview, so the capture makes no images
    expect(capture.updates).toContainEqual({ images: false, videoCodec: 'vp9', bitrate: 1_500_000 });
    // The state says which frame was sent last
    expect(named(sharer, 'screen.state', from).at(-1)).toMatchObject({ on: true, vq: videos(sharer).at(-1)!.q });
  });

  it('numbers the video frames without holes, with the clock of the images', async () => {
    const { sharer, capture } = await sharing();
    for (let i = 0; i < 3; i++) capture.change();
    const sent = videos(sharer);
    expect(sent.map((v) => v.q - sent[0].q)).toEqual(sent.map((_, i) => i));
    const lastImage = images(sharer).at(-1) as { f: number };
    expect(sent[0].f).toBeGreaterThan(lastImage.f);
  });

  it('uses a codec all of them can decode', async () => {
    const { sharer } = await sharing([['vp9', 'vp8'], ['vp8']]);
    expect(videos(sharer).at(-1)).toMatchObject({ c: 'vp8' });
  });

  it('keeps sending images while one participant has not said it can decode video', async () => {
    oldPeers = ['old'];
    const { sharer, capture, viewers } = await sharing();
    capture.change();
    await run(2000);
    expect(videos(sharer)).toEqual([]);
    expect(images(sharer).length).toBeGreaterThan(1);
    expect(viewers[0].store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('goes back to images when a participant without video joins', async () => {
    const { sharer, capture } = await sharing();
    expect(videos(sharer).length).toBeGreaterThan(0);
    const from = mark(sharer);
    const late = join('late', { decoders: async () => [] });
    look(late);
    await run(2000);
    capture.change();
    await run(2000);
    expect(videos(sharer, from)).toEqual([]);
    expect(images(sharer, from).length).toBeGreaterThan(0);
    expect(late.store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('returns to video with a key frame once a new participant says it can decode', async () => {
    const { sharer, capture } = await sharing();
    const from = mark(sharer);
    const late = join('late');
    look(late);
    await run(4000);
    capture.change();
    await run(1000);
    expect(videos(sharer, from)[0]).toMatchObject({ k: 1 });
    expect(late.store.sharers[0].video).toBeTruthy();
  });

  it('answers a key frame request', async () => {
    const { sharer, capture, viewers } = await sharing();
    await run(2000);
    const from = mark(sharer);
    sharer.store.onEvent('screen.key', { peer: viewers[0].id, userId: `u-${viewers[0].id}`, payload: { to: 'sharer' } });
    await run(100);
    expect(capture.updates.at(-1)).toEqual({ keyframe: true });
    expect(videos(sharer, from).map((v) => v.k)).toEqual([1]);
  });

  it.each(['more frames follow', 'the screen stays still'])('shows the picture again within 2 seconds of a lost frame (%s)', async (after) => {
    const { sharer, capture, viewers } = await sharing();
    await run(2000);
    let lost: number | null = null;
    // Every chunk of the next video frame
    lose = (name, payload) => {
      if (name !== 'screen.video') return false;
      const q = (payload as VideoChunk).q;
      lost ??= q;
      return q === lost;
    };
    const painted = viewers[0].decoding.frames;
    capture.change();
    expect(lost).not.toBeNull();
    for (let ms = 0; ms < 2000; ms += 200) {
      await run(200);
      if (after === 'more frames follow') capture.change();
    }
    expect(viewers[0].decoding.frames).toBeGreaterThan(painted);
    expect(named(viewers[0], 'screen.key')).not.toHaveLength(0);
    expect(viewers[0].store.sharers[0].video).toBeTruthy();
    expect(images(sharer, sharer.emitted.length - 1)).toEqual([]);
  });

  it('ignores a key frame request for someone else', async () => {
    const { sharer, capture, viewers } = await sharing();
    await run(2000);
    const before = capture.updates.length;
    sharer.store.onEvent('screen.key', { peer: viewers[0].id, userId: `u-${viewers[0].id}`, payload: { to: 'other' } });
    await run(1500);
    expect(capture.updates.slice(before).filter((u) => u.keyframe)).toEqual([]);
  });

  it('falls back to images for the rest of the share when the capture cannot encode', async () => {
    const { sharer, capture, viewers } = await sharing();
    const from = mark(sharer);
    capture.fail();
    await run(5000);
    expect(videos(sharer, from)).toEqual([]);
    expect(images(sharer, from).length).toBeGreaterThan(0);
    expect(viewers[0].store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('does not send frames too large to get through, asks for key frames, then sends images', async () => {
    const { sharer, capture, viewers } = await sharing();
    const from = mark(sharer);
    const keys = () => capture.updates.filter((u) => u.keyframe).length;
    const before = keys();
    capture.data = 'A'.repeat(VIDEO_MAX_CHUNKS * CHUNK_CHARS + 4);
    capture.change();
    await run(5000);
    // The second oversized frame (the first key frame asked for) is followed by one more request, the third gives up
    expect(keys() - before).toBe(OVERSIZE_GIVE_UP - 1);
    expect(videos(sharer, from)).toEqual([]);
    expect(images(sharer, from).length).toBeGreaterThan(0);
    expect(viewers[0].store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('a viewer that cannot show the video gets images at once', async () => {
    const { sharer, viewers } = await sharing();
    const from = mark(sharer);
    viewers[0].decoding.mode = 'error';
    sharer.store.onEvent('screen.query', { peer: viewers[0].id, userId: `u-${viewers[0].id}`, payload: {} });
    await run(3000);
    expect(viewers[0].emitted.some((e) => e.name === 'screen.watch' && !('codecs' in (e.payload as object)))).toBe(true);
    expect(images(sharer, from).length).toBeGreaterThan(0);
    expect(viewers[0].store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('holds the capture while the call cannot take more', async () => {
    const { sharer, capture } = await sharing();
    sharer.call.bufferedAmount = 1_000_000;
    capture.change();
    expect(capture.updates.at(-1)).toEqual({ hold: true });
    await run(500);
    expect(capture.updates.at(-1)).toEqual({ hold: true });
    sharer.call.bufferedAmount = 0;
    await run(500);
    expect(capture.updates.at(-1)).toEqual({ hold: false });
  });

  it('keeps the own preview while sending video', async () => {
    const { sharer, capture } = await sharing();
    sharer.store.showVideo({ remote: false, local: true });
    await run(2000);
    const before = sharer.store.localFrame?.data;
    const from = mark(sharer);
    capture.change();
    await run(100);
    expect(sharer.store.localFrame?.data).not.toBe(before);
    expect(videos(sharer, from)).toHaveLength(1);
    expect(images(sharer, from)).toEqual([]);
  });
});

describe('web capture (Windows screen and camera)', () => {
  beforeEach(() => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => ({
      drawImage() {},
      getImageData: () => ({ data: new Uint8ClampedArray(64 * 36 * 4).fill(pixel) }),
    })) as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => `data:image/jpeg;base64,/9j/${pixel}`);
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get').mockReturnValue(1919);
    vi.spyOn(HTMLVideoElement.prototype, 'videoHeight', 'get').mockReturnValue(1081);
    const track = { stop: vi.fn(), addEventListener: vi.fn(), getSettings: () => ({}), kind: 'video' };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia: async () => stream, getUserMedia: async () => stream, enumerateDevices: async () => [] } });
  });

  async function sharing(encoding = fakeEncoding()) {
    const sharer = join('sharer', { encodeEnv: encoding.env, encoders: async () => ['vp9'] });
    const viewer = join('viewer');
    look(viewer);
    await run(100);
    await sharer.store.toggleScreen();
    await run(3000);
    return { sharer, viewer, encoding };
  }

  it('encodes even sizes with the settings of the quality, a key frame first', async () => {
    const { sharer, viewer, encoding } = await sharing();
    expect(encoding.configs.at(-1)).toMatchObject({ codec: 'vp09.00.40.08', width: 1280, height: 720, bitrate: 1_200_000, framerate: 5, latencyMode: 'realtime', contentHint: 'text' });
    // The color matrix the encoder said goes with every key frame, so that the viewer decodes the colors right
    expect(videos(sharer)[0]).toMatchObject({ k: 1, c: 'vp9', m: 'smpte170m', d: 'AQID' });
    expect(viewer.store.sharers[0].video).toBeTruthy();
    expect(viewer.decoding.configs.at(-1)?.colorSpace?.matrix).toBe('smpte170m');
  });

  it('a still screen is sharpened and then not encoded again', async () => {
    const { sharer } = await sharing();
    const from = mark(sharer);
    await run(10_000);
    expect(videos(sharer, from)).toEqual([]);
    pixel = 200;
    await run(2000);
    expect(videos(sharer, from).map((v) => v.k)).toEqual([0, 0, 0]);
    expect(images(sharer, from)).toEqual([]);
  });

  it('encodes a key frame on request, also of a still screen', async () => {
    const { sharer } = await sharing();
    await run(2000);
    const from = mark(sharer);
    sharer.store.onEvent('screen.key', { peer: 'viewer', userId: 'u-viewer', payload: { to: 'sharer' } });
    await run(2000);
    expect(videos(sharer, from).map((v) => v.k)).toEqual([1]);
    expect(videos(sharer, from)[0]!.m).toBe('smpte170m');
  });

  it('does not send a frame too large to get through, encodes it smaller, and tries the full size later', async () => {
    const encoding = fakeEncoding();
    encoding.bytes = (config) => (config.width > 1000 ? 1_000_000 : 1000);
    const { sharer, viewer } = await sharing(encoding);
    expect(videos(sharer).length).toBeGreaterThan(0);
    expect(videos(sharer)[0]).toMatchObject({ k: 1, n: 1 });
    expect(encoding.configs.at(-1)!.width).toBeLessThan(1000);
    expect(viewer.store.sharers[0].video).toBeTruthy();
    const full = () => encoding.configs.filter((c) => c.width === 1280).length;
    const before = full();
    await run(FULL_SIZE_RETRY_MS);
    const from = mark(sharer);
    pixel = 200;
    await run(3000);
    expect(full()).toBe(before + 1);
    expect(videos(sharer, from).length).toBeGreaterThan(0);
    expect(videos(sharer, from)[0]).toMatchObject({ k: 1 });
    expect(images(sharer, from)).toEqual([]);
  });

  it('falls back to images when frames stay too large', async () => {
    const encoding = fakeEncoding();
    encoding.bytes = () => 1_000_000;
    const { sharer, viewer } = await sharing(encoding);
    expect(videos(sharer)).toEqual([]);
    expect(encoding.keys).toHaveLength(OVERSIZE_GIVE_UP);
    expect(images(sharer).length).toBeGreaterThan(0);
    expect(viewer.store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
  });

  it('shrinks frames longer than this call takes at once (Android)', async () => {
    const encoding = fakeEncoding();
    encoding.bytes = (config) => (config.width > 1000 ? 200_000 : 1000);
    const sharer = join('sharer', { encodeEnv: encoding.env, encoders: async () => ['vp9'], maxVideoChars: 160 * 1024 });
    const viewer = join('viewer');
    look(viewer);
    await sharer.store.toggleCamera();
    await run(5000);
    expect(videos(sharer).length).toBeGreaterThan(0);
    expect(videos(sharer).every((v) => v.n === 1)).toBe(true);
    expect(encoding.configs.at(-1)!.width).toBeLessThan(1000);
  });

  it('a window being resized gives at most one new size a second', async () => {
    const encoding = fakeEncoding();
    const { sharer } = await sharing(encoding);
    await run(2000);
    const width = vi.spyOn(HTMLVideoElement.prototype, 'videoWidth', 'get');
    const from = mark(sharer);
    const configs = encoding.configs.length;
    // A new size at every capture for 4 seconds (5 fps)
    for (let i = 1; i <= 20; i++) {
      width.mockReturnValue(1919 - 20 * i);
      pixel = 100 + i * 5;
      await run(200);
    }
    const sizes = encoding.configs.length - configs;
    expect(sizes).toBeGreaterThanOrEqual(3);
    expect(sizes).toBeLessThanOrEqual(5);
    expect(videos(sharer, from).filter((v) => v.k === 1).length).toBe(sizes);
  });

  it.each(['error', 'silent'] as const)('falls back to images when the encoder fails (%s)', async (mode) => {
    const encoding = fakeEncoding();
    encoding.mode = mode;
    const { sharer, viewer } = await sharing(encoding);
    await run(5000);
    expect(videos(sharer)).toEqual([]);
    expect(images(sharer).length).toBeGreaterThan(1);
    expect(viewer.store.sharers[0].dataUrl).toContain('data:image/jpeg;base64,');
    expect(encoding.closed).toBeGreaterThan(0);
  });

  it('sends images where the device does not encode (Android)', async () => {
    const sharer = join('sharer', { encodeEnv: null });
    const viewer = join('viewer');
    look(viewer);
    await run(100);
    await sharer.store.toggleCamera();
    await run(3000);
    expect(videos(sharer)).toEqual([]);
    expect(images(sharer).length).toBeGreaterThan(0);
  });
});
