import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LinuxMic, REFRESH_MS } from './linuxMic';
import { MicLag, crossfade } from './micLag';

// The AudioContext of a way stands for the way itself: the test pushes the chunks of each one by hand
const captures = vi.hoisted(() => [] as { push: (c: Float32Array) => void; lose: () => void; stopped: boolean }[]);
vi.mock('./micTap', () => ({
  MicTap: class {
    stopped = false;
    private chunks: Float32Array[] = [];
    private lost = false;
    constructor(_ctx: unknown, _src: unknown, private readonly onClock: () => void) {
      captures.push(this);
    }
    push(c: Float32Array) {
      this.chunks.push(c);
      this.onClock();
    }
    lose() {
      this.lost = true;
    }
    read() {
      const r = { chunks: this.chunks, lost: this.lost };
      this.chunks = [];
      this.lost = false;
      return r;
    }
    stop() {
      this.stopped = true;
    }
  },
}));

const CHUNK = 128;
const RATE = 48000;
/** One frame of what is sent (50 ms), in chunks */
const FRAME = Math.ceil((RATE * 0.05) / CHUNK);

class FakeContext {
  sampleRate = RATE;
  currentTime = 0;
  state = 'running';
  closed = false;
  onstatechange: (() => void) | null = null;
  createGain = () => ({ gain: { value: 1 }, connect() {} });
  createAnalyser = () => ({ fftSize: 0 });
  createMediaStreamSource = () => ({ connect() {} });
  resume = vi.fn(async () => {});
  close = async () => void (this.closed = true);
}

class FakeTrack {
  enabled = true;
  readyState = 'live';
  stopped = false;
  clones: FakeTrack[] = [];
  clone() {
    const t = new FakeTrack();
    this.clones.push(t);
    return t;
  }
  stop() {
    this.stopped = true;
  }
}

/** The sound of the microphone: every sample is different, so a position can be told from it */
const sound = (from: number, amp: number) => Float32Array.from({ length: CHUNK }, (_, i) => amp * Math.sin((from + i) ** 2 * 0.37 + from + i));

function setup() {
  const source = new FakeTrack();
  const contexts: FakeContext[] = [];
  const out: Float32Array[] = [];
  const h = {
    time: 0,
    makeContext: () => {
      const c = new FakeContext();
      contexts.push(c);
      return c as unknown as AudioContext;
    },
    now: () => h.time,
    volume: () => 1,
    onChunk: (c: Float32Array) => void out.push(c),
    onWay: vi.fn(),
  };
  const mic = new LinuxMic(source as unknown as MediaStreamTrack, h);
  let pos = 0;
  /**
   * `n` chunks of the microphone. The way in use gives what was `behind` chunks ago; the newest way gives the present.
   * `amp` is the loudness at each position
   */
  const play = (n: number, behind: number, amp: (chunk: number) => number) => {
    for (let i = 0; i < n; i++, pos++) {
      const [used, next] = captures.filter((c) => !c.stopped);
      next?.push(sound(pos * CHUNK, amp(pos)));
      if (pos >= behind) used.push(sound((pos - behind) * CHUNK, amp(pos - behind)));
    }
  };
  return { source, contexts, out, h, mic, play, at: () => pos };
}

const live = () => captures.filter((c) => !c.stopped).length;
const QUIET = 0.001;
const NOISE = 0.015;
const VOICE = 0.3;

beforeEach(() => {
  captures.length = 0;
  vi.stubGlobal('MediaStream', class {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('MicLag', () => {
  it('tells how far behind the way in use is, whatever the boundaries of its chunks are', () => {
    const lag = new MicLag([0.004]);
    const all = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * i));
    for (let i = 1000; i < 3000; i += 128) lag.pushFresh(all.slice(i, i + 128));
    const fresh = 1000 + Math.ceil(2000 / 128) * 128;
    expect(lag.samples).toBeNull();
    for (let i = 0; i < 1500; i += 100) lag.pushUsed(all.slice(i, i + 100));
    expect(lag.samples).toBe(fresh - 1500);
  });

  it('tells when the new way is the later one', () => {
    const lag = new MicLag([0.004]);
    const all = Float32Array.from({ length: 2000 }, (_, i) => Math.sin(i * i));
    for (let i = 0; i < 1280; i += 128) lag.pushUsed(all.slice(i, i + 128));
    lag.pushFresh(new Float32Array(128));
    lag.pushFresh(all.slice(900, 1028));
    expect(lag.samples).toBe(1028 - 1280);
  });

  it('does not take digital silence for a match', () => {
    const lag = new MicLag([0.004]);
    lag.pushFresh(new Float32Array(128));
    lag.pushUsed(new Float32Array(128));
    expect(lag.samples).toBeNull();
    expect(lag.quiet(0, 0)).toBe(false);
  });
});

it('crossfade goes from the one to the other without a jump', () => {
  const out = crossfade(new Float32Array(100).fill(1), new Float32Array(100).fill(0));
  expect(out[0]).toBeCloseTo(0.99);
  expect(out.at(-1)).toBe(0);
  for (let i = 1; i < out.length; i++) expect(Math.abs(out[i] - out[i - 1])).toBeLessThan(0.02);
});

describe('LinuxMic', () => {
  it('moves to the new way in a pause, skips only what is quiet, and leaves nothing open', () => {
    const { mic, play, out, contexts, source, h } = setup();
    mic.startCapture();
    const behind = 40;
    // Speaking until chunk 100, then quiet
    play(300, behind, (c) => (c < 100 ? VOICE : QUIET));
    expect(contexts[0].closed).toBe(true);
    expect(source.clones.map((t) => t.stopped)).toEqual([true, false]);
    expect(live()).toBe(1);
    expect(h.onWay).toHaveBeenCalledTimes(2);
    // All of the voice came out once, in order
    const voice = out.filter((c) => c.some((v) => Math.abs(v) > 0.05));
    expect(voice).toHaveLength(100);
    voice.forEach((c, i) => expect(c).toEqual(sound(i * CHUNK, VOICE)));
    // and the delay is gone from the output
    expect(out).toHaveLength(300 - behind);
  });

  it('does not cut into speech, and drops the new way when the delay is less than a frame', () => {
    const { mic, play, contexts, h } = setup();
    mic.startCapture();
    play(400, FRAME - 2, () => VOICE);
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
    expect(live()).toBe(1);
    // and looks again later
    h.time = REFRESH_MS - 1;
    mic.tick(h.time);
    expect(contexts).toHaveLength(2);
    h.time = REFRESH_MS;
    mic.tick(h.time);
    expect(contexts).toHaveLength(3);
  });

  it('moves between words in a noisy place, where the sound never stops', () => {
    const { mic, play, contexts } = setup();
    mic.startCapture();
    play(300, FRAME * 2, (c) => (c < 150 ? VOICE : NOISE));
    expect(contexts[0].closed).toBe(true);
  });

  it('moves in the middle of a sound only when no pause came in all the time', () => {
    const { mic, play, contexts, h, out } = setup();
    mic.startCapture();
    play(400, FRAME * 2, () => VOICE);
    h.time = REFRESH_MS - 1;
    mic.tick(h.time);
    play(1, FRAME * 2, () => VOICE);
    expect(contexts[0].closed).toBe(false);
    h.time = REFRESH_MS;
    mic.tick(h.time);
    const before = out.length;
    play(1, FRAME * 2, () => VOICE);
    expect(contexts[0].closed).toBe(true);
    expect(out).toHaveLength(before + 1);
  });

  it('does not move to a way that is not faster, as the same sound would be sent twice', () => {
    const { mic, contexts } = setup();
    mic.startCapture();
    const [used, next] = captures;
    for (let i = 0; i < 50; i++) {
      used.push(sound(i * CHUNK, QUIET));
      next.push(sound(i * CHUNK, QUIET));
    }
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
  });

  it.each([0, 1])('gives up the comparison when way %i lost some of the sound, as the positions are not known then', (i) => {
    const { mic, play, contexts, out } = setup();
    mic.startCapture();
    play(50, 40, () => VOICE);
    captures[i].lose();
    const before = out.length;
    play(1, 40, () => VOICE);
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
    expect(out).toHaveLength(before + 1);
  });

  it('opens one way at a time, and none while muted or after the device is gone', () => {
    const { mic, contexts, source } = setup();
    mic.refresh('pause');
    expect(contexts).toHaveLength(1); // nobody else is in the call yet
    mic.startCapture();
    mic.refresh('pause');
    expect(contexts).toHaveLength(2);
    mic.setEnabled(false);
    expect(contexts[1].closed).toBe(true);
    mic.tick(REFRESH_MS * 2);
    expect(contexts).toHaveLength(2);
    expect(source.clones[0].enabled).toBe(false);
    mic.setEnabled(true);
    expect(contexts).toHaveLength(3);
    expect(source.clones.map((t) => t.enabled)).toEqual([true, true, true]);
    mic.setEnabled(false);
    source.readyState = 'ended';
    mic.setEnabled(true);
    expect(contexts).toHaveLength(3);
  });

  it('closes every way when the call ends while one is being opened', () => {
    const { mic, contexts, source, out } = setup();
    mic.startCapture();
    mic.stop();
    expect(contexts.every((c) => c.closed)).toBe(true);
    expect(source.clones.every((t) => t.stopped)).toBe(true);
    expect(live()).toBe(0);
    mic.refresh('pause');
    mic.tick(REFRESH_MS * 3);
    expect(contexts).toHaveLength(2);
    expect(out).toHaveLength(0);
  });

  it('keeps the way in use when a new one cannot be opened', () => {
    const { mic, h, play, source } = setup();
    h.makeContext = () => {
      throw new Error('no more contexts');
    };
    mic.startCapture();
    play(10, 0, () => VOICE);
    expect(live()).toBe(1);
    expect(source.clones.map((t) => t.stopped)).toEqual([false, true]);
  });
});
