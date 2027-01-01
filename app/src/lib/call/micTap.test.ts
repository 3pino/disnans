import { describe, expect, it, vi } from 'vitest';
import { MicTap, QUANTUM } from './micTap';

const RATE = 48000;
const HISTORY = 32768;

/** An AudioContext whose audio thread runs when the test says so. `sound`: the sample at each position */
function setup(sound: (i: number) => number = (i) => Math.fround(Math.sin(i * i))) {
  let written = 0;
  let time = 0;
  const hooks = { read: () => {} };
  const node = () => ({ connect: vi.fn(), disconnect: vi.fn() });
  const clock = { ...node(), onaudioprocess: null as (() => void) | null };
  const ctx = {
    sampleRate: RATE,
    get currentTime() {
      return time / RATE;
    },
    destination: {},
    createAnalyser: () => ({
      ...node(),
      fftSize: 0,
      getFloatTimeDomainData: (b: Float32Array) => {
        for (let i = 0; i < HISTORY; i++) b[i] = written - HISTORY + i < 0 ? 0 : sound(written - HISTORY + i);
        hooks.read();
      },
    }),
    createScriptProcessor: () => clock,
    createGain: () => ({ ...node(), gain: { value: 1 } }),
  };
  const src = node();
  const onClock = vi.fn();
  const tap = new MicTap(ctx as unknown as AudioContext, src as unknown as AudioNode, onClock);
  const write = (quanta: number) => void (written += quanta * QUANTUM);
  const run = (quanta: number) => {
    write(quanta);
    time = written;
  };
  const read = () => {
    const { chunks, lost } = tap.read();
    return { got: chunks.flatMap((c) => [...c]), lost };
  };
  const expected = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => sound(from + i));
  return { tap, src, clock, onClock, hooks, run, write, read, expected, at: () => written };
}

describe('MicTap', () => {
  it('gives every sample once, however late it is read', () => {
    const { run, read, expected } = setup();
    run(300);
    expect(read()).toEqual({ got: [], lost: false });
    const got: number[] = [];
    for (const n of [8, 1, 0, 30, 200, 8]) {
      run(n);
      const r = read();
      expect(r.lost).toBe(false);
      got.push(...r.got);
    }
    expect(got).toEqual(expected(300 * QUANTUM, 547 * QUANTUM));
  });

  it('gives every sample once when the audio thread goes on during the reading', () => {
    const { run, write, read, hooks, expected, at } = setup();
    run(300);
    read();
    const got: number[] = [];
    // The samples are there, and the time has not moved yet
    run(8);
    write(1);
    got.push(...read().got);
    // The time moves on after the samples were taken
    hooks.read = () => {
      hooks.read = () => {};
      run(3);
    };
    got.push(...read().got);
    run(5);
    got.push(...read().got);
    expect(got).toEqual(expected(300 * QUANTUM, at()));
  });

  it('goes by the time in digital silence, and finds the sound after it', () => {
    const start = 340 * QUANTUM;
    const { run, read } = setup((i) => (i < start ? 0 : Math.fround(Math.sin(i * i))));
    run(300);
    read();
    run(20);
    expect(read()).toEqual({ got: new Array(20 * QUANTUM).fill(0), lost: false });
    run(30);
    const { got, lost } = read();
    expect(lost).toBe(false);
    expect(got).toHaveLength(30 * QUANTUM);
    expect(got.findIndex((v) => v !== 0)).toBe(20 * QUANTUM + [...Array(99)].findIndex((_, i) => Math.fround(Math.sin((start + i) ** 2)) !== 0));
  });

  it('tells when the page was busy for longer than the history, and gives what is left', () => {
    const { run, read, expected, at } = setup();
    run(300);
    read();
    run(1000);
    expect(read()).toEqual({ got: expected(at() - HISTORY, at()), lost: true });
    run(4);
    expect(read()).toEqual({ got: expected(at() - 4 * QUANTUM, at()), lost: false });
  });

  it('lets go of the nodes', () => {
    const { tap, src, clock, onClock } = setup();
    clock.onaudioprocess?.();
    expect(onClock).toHaveBeenCalledTimes(1);
    tap.stop();
    expect(clock.onaudioprocess).toBeNull();
    expect(src.disconnect).toHaveBeenCalled();
  });
});
