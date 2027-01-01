import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LinuxMic, REFRESH_MS } from './linuxMic';
import { crossfade, lagBetween, quiet } from './micLag';

// The AudioContext of a way stands for the way itself: the test pushes the chunks of each one by hand
const captures = vi.hoisted(() => [] as { push: (...c: Float32Array[]) => void; recent: Float32Array; stopped: boolean }[]);
vi.mock('./micTap', () => ({
  QUANTUM: 128,
  MicTap: class {
    stopped = false;
    recent = new Float32Array(32768);
    private chunks: Float32Array[] = [];
    constructor(_ctx: unknown, _src: unknown, private readonly onClock: () => void) {
      captures.push(this);
    }
    push(...c: Float32Array[]) {
      this.chunks.push(...c);
      this.onClock();
    }
    read() {
      const chunks = this.chunks;
      this.chunks = [];
      for (const c of chunks) {
        this.recent.copyWithin(0, c.length);
        this.recent.set(c, this.recent.length - c.length);
      }
      return chunks;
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

/** In the middle of a call: the others heard the way in use (0 in every list), and a new one (1) was just opened */
function inCall() {
  const s = setup();
  s.mic.startCapture();
  captures[1].push(sound(-9999, 0.3));
  captures[0].push(sound(-99999, 0.3));
  for (const list of [captures, s.contexts, s.source.clones]) list.shift();
  s.out.length = 0;
  s.h.onWay.mockClear();
  s.mic.refresh('pause');
  return s;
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

describe('lagBetween', () => {
  const all = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i * i));

  it('tells how far apart the two are, whichever is ahead', () => {
    expect(lagBetween(all.slice(0, 2000), all.slice(1000, 3333))).toBe(1333);
    expect(lagBetween(all.slice(1000, 3333), all.slice(0, 2000))).toBe(-1333);
    expect(lagBetween(all.slice(0, 2000), all.slice(0, 2000))).toBe(0);
  });

  it('does not take digital silence for a match', () => {
    expect(lagBetween(new Float32Array(1000), new Float32Array(1000))).toBeNull();
  });

  it('says so when the two have nothing in common', () => {
    expect(lagBetween(all.slice(0, 1000), all.slice(2000))).toBeNull();
  });
});

it('quiet looks at all of the last samples, and only at those', () => {
  const s = new Float32Array(1000);
  s.fill(0.3, 100, 228);
  expect(quiet(s, 772, 0.1)).toBe(true);
  expect(quiet(s, 900, 0.1)).toBe(false);
  expect(quiet(new Float32Array(1000), 1001, 0.1)).toBe(false); // not known
});

it('crossfade goes from the one to the other without a jump', () => {
  const out = crossfade(new Float32Array(100).fill(1), new Float32Array(100).fill(0));
  expect(out[0]).toBeCloseTo(0.99);
  expect(out.at(-1)).toBe(0);
  for (let i = 1; i < out.length; i++) expect(Math.abs(out[i] - out[i - 1])).toBeLessThan(0.02);
});

describe('LinuxMic', () => {
  it('moves to the new way in a pause, skips only what is quiet, and leaves nothing open', () => {
    const { play, out, contexts, source, h } = inCall();
    const behind = 40;
    // Speaking until chunk 100, then quiet
    play(300, behind, (c) => (c < 100 ? VOICE : QUIET));
    expect(contexts[0].closed).toBe(true);
    expect(source.clones.map((t) => t.stopped)).toEqual([true, false]);
    expect(live()).toBe(1);
    expect(h.onWay).toHaveBeenCalledTimes(1);
    // All of the voice came out once, in order
    const voice = out.filter((c) => c.some((v) => Math.abs(v) > 0.05));
    expect(voice).toHaveLength(100);
    voice.forEach((c, i) => expect(c).toEqual(sound(i * CHUNK, VOICE)));
    // and the delay is gone from the output
    expect(out).toHaveLength(300 - behind);
  });

  it('does not cut into speech, and drops the new way when the delay is less than a frame', () => {
    const { mic, play, contexts, h } = inCall();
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
    const { play, contexts } = inCall();
    play(300, FRAME * 2, (c) => (c < 150 ? VOICE : NOISE));
    expect(contexts[0].closed).toBe(true);
  });

  it('moves in the middle of a sound only when no pause came in all the time', () => {
    const { mic, play, contexts, h, out } = inCall();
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
    const { contexts } = inCall();
    const [used, next] = captures;
    for (let i = 0; i < 50; i++) {
      used.push(sound(i * CHUNK, QUIET));
      next.push(sound(i * CHUNK, QUIET));
    }
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
  });

  it('moves in a pause of a microphone with a noise gate, which gives digital silence', () => {
    const { play, contexts } = inCall();
    play(300, FRAME * 2, (c) => (c < 150 ? VOICE : 0));
    expect(contexts[0].closed).toBe(true);
  });

  it('compares again after WebKitGTK put zeros into the way in use', () => {
    const { play, contexts } = inCall();
    play(FRAME * 2, FRAME * 2, () => VOICE);
    captures[0].push(new Float32Array(CHUNK));
    play(150, FRAME * 2, () => VOICE);
    expect(contexts.map((c) => c.closed)).toEqual([false, false]);
    play(200, FRAME * 2, () => QUIET);
    expect(contexts[0].closed).toBe(true);
  });

  it('moves only while nobody speaks when the two cannot be compared', () => {
    const { mic, contexts, h } = inCall();
    const [used, next] = captures;
    /** Chunks `from` to `to` of the way in use, which is further behind than what is kept of the sound (256 chunks) */
    const play = (from: number, to: number, amp: number) => {
      const chunks = (ahead: number) => Array.from({ length: to - from }, (_, i) => sound((from + i + ahead) * CHUNK, amp));
      next.push(...chunks(300));
      used.push(...chunks(0));
    };
    play(0, 300, VOICE);
    h.time = REFRESH_MS;
    mic.tick(h.time);
    play(300, 308, VOICE);
    play(308, 556, NOISE);
    expect(contexts[0].closed).toBe(false);
    play(556, 564, NOISE);
    expect(contexts[0].closed).toBe(true);
  });

  it('does not move to a way that gives no sound', () => {
    const { mic, contexts, h } = inCall();
    for (let i = 0; i < 50; i++) captures[0].push(sound(i * CHUNK, VOICE));
    h.time = REFRESH_MS;
    mic.tick(h.time);
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
  });

  it('does not take the chunks that were read together for a delay', () => {
    const { contexts, out } = inCall();
    const [used, next] = captures;
    const batch = Array.from({ length: 8 }, (_, i) => sound(i * CHUNK, QUIET));
    next.push(...batch);
    used.push(...batch);
    expect(contexts.map((c) => c.closed)).toEqual([false, true]);
    expect(out).toEqual(batch);
  });

  /** What a way gives when it began with the 44.1 kHz silence of a muted track: stretched, so nothing of it is the same */
  const stretched = (from: number) => Float32Array.from({ length: CHUNK }, (_, i) => VOICE * Math.sin(((from + i) * 44100) / RATE));

  it('leaves the way that was opened while muted as soon as the new one gives sound, although nobody pauses', () => {
    const { mic, contexts, out } = setup();
    mic.setEnabled(false);
    mic.startCapture();
    captures[0].push(new Float32Array(CHUNK));
    mic.setEnabled(true);
    const [used, next] = captures;
    next.push(new Float32Array(CHUNK));
    used.push(stretched(0));
    expect(contexts.map((c) => c.closed)).toEqual([false, false]);
    next.push(sound(0, VOICE));
    used.push(stretched(CHUNK));
    expect(contexts.map((c) => c.closed)).toEqual([true, false]);
    next.push(sound(CHUNK, VOICE));
    expect(out.at(-1)).toEqual(sound(CHUNK, VOICE));
  });

  it('leaves it also when unmuted before anyone else was there', () => {
    const { mic, contexts } = setup();
    mic.setEnabled(false);
    mic.setEnabled(true);
    expect(contexts).toHaveLength(1);
    mic.startCapture();
    captures[1].push(sound(0, VOICE));
    captures[0].push(stretched(0));
    expect(contexts.map((c) => c.closed)).toEqual([true, false]);
  });

  it('leaves it at the first word, however long a microphone with a noise gate is silent after unmuting', () => {
    const { mic, contexts, h } = setup();
    mic.startCapture();
    mic.setEnabled(false);
    mic.setEnabled(true);
    for (let i = 0; i < 5; i++) {
      h.time += REFRESH_MS / 2;
      for (const c of captures.filter((c) => !c.stopped).reverse()) c.push(new Float32Array(CHUNK));
      mic.tick(h.time);
    }
    expect(contexts.filter((c) => !c.closed)).toHaveLength(2);
    const [used, next] = captures.filter((c) => !c.stopped);
    next.push(sound(0, VOICE));
    used.push(stretched(0));
    expect(contexts[0].closed).toBe(true);
    expect(live()).toBe(1);
  });

  it('keeps the way in use after unmuting when the new one is not ahead of it', () => {
    const { mic, contexts, out } = setup();
    mic.startCapture();
    mic.setEnabled(false);
    mic.setEnabled(true);
    const [used, next] = captures.filter((c) => !c.stopped);
    used.push(sound(0, VOICE), sound(CHUNK, VOICE));
    next.push(sound(0, VOICE));
    used.push(sound(CHUNK * 2, VOICE));
    expect(contexts[0].closed).toBe(false);
    expect(live()).toBe(1);
    expect(out).toEqual([0, 1, 2].map((i) => sound(CHUNK * i, VOICE)));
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
