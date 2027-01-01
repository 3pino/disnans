// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REFRESH_MS } from './linuxMic';
import { WebAudio } from './webAudio';

const os = vi.hoisted(() => ({ linux: true }));
vi.mock('../platform', () => ({ isAndroid: () => false, isLinuxDesktop: () => os.linux }));
const captures = vi.hoisted(() => [] as { ctx: unknown; push: (c: Float32Array, at: number) => void; stopped: boolean; recent?: Float32Array }[]);
vi.mock('./capture', () => ({
  startCapture: (ctx: unknown, _src: unknown, push: (c: Float32Array, at: number) => void) => {
    const c = { ctx, push, stopped: false };
    captures.push(c);
    return { stop: () => void (c.stopped = true) };
  },
}));
vi.mock('./micTap', () => ({
  QUANTUM: 128,
  MicTap: class {
    private chunks: Float32Array[] = [];
    private readonly c;
    constructor(ctx: unknown, _src: unknown, onClock: () => void) {
      this.c = { ctx, stopped: false, recent: this.recent, push: (c: Float32Array) => (this.chunks.push(c), onClock()) };
      captures.push(this.c);
    }
    recent = new Float32Array(4800);
    read = () => this.chunks.splice(0);
    stop = () => void (this.c.stopped = true);
  },
}));

let contexts: FakeContext[];
let tracks: FakeTrack[];
/** What the next contexts are in after resume() */
let resumed: 'running' | 'suspended';

class FakeContext {
  state = 'suspended';
  sampleRate = 48000;
  currentTime = 0;
  destination = {};
  onstatechange = null;
  constructor() {
    contexts.push(this);
  }
  createGain = () => ({ gain: { value: 1 }, connect() {} });
  createAnalyser = () => ({ fftSize: 0, connect() {}, getByteTimeDomainData: (b: Uint8Array) => b.fill(128) });
  createMediaStreamSource = () => ({ connect() {} });
  resume = async () => void (this.state = resumed);
  close = async () => void (this.state = 'closed');
}

class FakeTrack {
  enabled = true;
  readyState = 'live';
  constructor() {
    tracks.push(this);
  }
  clone = () => new FakeTrack();
  stop = () => void (this.readyState = 'ended');
  addEventListener() {}
  removeEventListener() {}
}

const open = () => contexts.filter((c) => c.state !== 'closed').length;
const liveTracks = () => tracks.filter((t) => t.readyState === 'live').length;

function setup() {
  const sent: unknown[] = [];
  const h = {
    time: 0,
    joined: true,
    listed: true,
    muted: false,
    deafened: false,
    peerId: 'me',
    others: [{ peer: 'p', user_id: 'u', status: { muted: false, deafened: false, device: 'laptop' } }],
    settings: { micVolume: 1, outVolume: 1, limiter: false, limitDb: -6, inputId: null },
    deps: { now: () => h.time, audio: { attach: () => () => {} }, toast: vi.fn() },
    refresh: vi.fn(),
  };
  const audio = new WebAudio(h as never, (ev) => void sent.push(ev));
  const track = new FakeTrack();
  const stream = { getAudioTracks: () => [track], getTracks: () => [track] } as unknown as MediaStream;
  /** One frame through the way in use */
  const push = (amp: number) => {
    const c = Float32Array.from({ length: 4800 }, (_, i) => amp * Math.sin(i * i));
    captures.filter((x) => !x.stopped)[0].push(c, 0);
  };
  return { audio, h, stream, sent, push };
}

beforeEach(() => {
  contexts = [];
  tracks = [];
  captures.length = 0;
  os.linux = true;
  resumed = 'running';
  vi.stubGlobal('AudioContext', FakeContext);
  vi.stubGlobal('MediaStream', class {});
  for (const m of ['info', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the microphone on Linux', () => {
  it('opens a new way when sending stops for silence, and when unmuted, but not while muted', async () => {
    const { audio, h, stream, push, sent } = setup();
    await audio.start(stream);
    audio.reconcile();
    audio.tick(0);
    expect(contexts).toHaveLength(3); // the playback, the microphone, and a new one as the queue grew before anyone was there
    h.time = REFRESH_MS;
    captures[1].recent?.fill(0.3);
    push(0.3);
    expect(open()).toBe(2);
    expect(sent.length).toBeGreaterThan(0);
    h.time += 400;
    push(0);
    expect(open()).toBe(2);
    h.time += 200;
    push(0);
    expect(open()).toBe(3);
    push(0);
    expect(open()).toBe(3);

    h.muted = true;
    audio.applyMute();
    expect(open()).toBe(2);
    expect(tracks.filter((t) => t.readyState === 'live').every((t) => !t.enabled)).toBe(true);
    h.muted = false;
    audio.applyMute();
    expect(open()).toBe(3);
    expect(tracks.filter((t) => t.readyState === 'live').every((t) => t.enabled)).toBe(true);

    audio.stop();
    expect(open()).toBe(0);
    expect(liveTracks()).toBe(0);
  });

  it('leaves no microphone behind when the call ends while it is being opened', async () => {
    const { audio, stream } = setup();
    const started = audio.start(stream);
    audio.stop();
    await expect(started).rejects.toThrow();
    expect(open()).toBe(0);
    expect(liveTracks()).toBe(0);
  });

  it('opens the microphone again when its clock stops, and closes the old one', async () => {
    const { audio, h, stream } = setup();
    await audio.start(stream);
    audio.reconcile();
    audio.tick(0);
    const step = (t: number) => {
      h.time = t;
      contexts[0].currentTime = t; // the playback goes on
      audio.watchOutput(t);
    };
    step(1);
    step(2000);
    expect(contexts[1].state).toBe('running');
    step(3100);
    await Promise.resolve();
    expect(contexts.slice(0, 3).map((c) => c.state)).toEqual(['closed', 'closed', 'closed']);
    expect(open()).toBe(2);
    expect(liveTracks()).toBe(2); // the one from getUserMedia, and the one of the new way
    audio.stop();
    expect(liveTracks()).toBe(0);
  });

  it('takes the sound as on the other systems when its own AudioContext does not run', async () => {
    const { audio, stream } = setup();
    resumed = 'suspended';
    await audio.start(stream);
    expect(open()).toBe(1);
    expect(liveTracks()).toBe(1);
    audio.reconcile();
    audio.tick(0);
    expect(captures).toHaveLength(1);
    expect(captures[0].ctx).toBe(contexts[0]);
    audio.stop();
    expect(open()).toBe(0);
  });
});

it('on the other systems, the microphone stays in the AudioContext of the playback', async () => {
  os.linux = false;
  const { audio, h, stream, push } = setup();
  await audio.start(stream);
  audio.reconcile();
  audio.tick(0);
  push(0.3);
  h.time = 1000;
  push(0);
  audio.tick(REFRESH_MS * 2);
  expect(contexts).toHaveLength(1);
  expect(tracks).toHaveLength(1);
  expect(captures).toHaveLength(1);
});
