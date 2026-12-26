import { describe, expect, it } from 'vitest';
import { Audience, WatchSignal } from './watch';

describe('送り手が覚える合図', () => {
  it('合図の無い相手は見ているとみなし、古い版がいるものとして扱う', () => {
    const a = new Audience();
    expect(a.state(['x'], 0)).toEqual({ wanted: true, supported: false });
    a.note('x', false, 0);
    expect(a.state(['x'], 0)).toEqual({ wanted: false, supported: true });
    expect(a.state(['x', 'old'], 0)).toEqual({ wanted: true, supported: false });
  });

  it('自分だけなら送らない', () => {
    expect(new Audience().state([], 0)).toEqual({ wanted: false, supported: false });
  });

  it('見るのをやめてから 10 秒は送る', () => {
    const a = new Audience();
    a.note('x', true, 0);
    a.note('x', false, 1000);
    a.note('x', false, 8000);
    expect(a.state(['x'], 10_999).wanted).toBe(true);
    expect(a.state(['x'], 11_000).wanted).toBe(false);
  });

  it('合図が 10 秒を超えて途切れた相手は、見ているとみなす', () => {
    const a = new Audience();
    a.note('x', false, 0);
    expect(a.state(['x'], 10_000).wanted).toBe(false);
    expect(a.state(['x'], 10_001)).toEqual({ wanted: true, supported: true });
  });

  it('見始め（合図が無い・見ていない・途切れた後の「見ている」）を区別する', () => {
    const a = new Audience();
    expect(a.note('x', true, 0)).toBe(true);
    expect(a.note('x', true, 3000)).toBe(false);
    expect(a.note('x', false, 4000)).toBe(false);
    expect(a.note('x', true, 5000)).toBe(true);
    expect(a.note('x', true, 20_000)).toBe(true);
  });

  it('いなくなった相手と、つなぎ直した後の相手は、合図が無いに戻る', () => {
    const a = new Audience();
    a.note('x', false, 0);
    a.note('y', false, 0);
    a.retain(['y']);
    expect(a.state(['x'], 0).wanted).toBe(true);
    expect(a.state(['y'], 0).wanted).toBe(false);
    a.reset();
    expect(a.state(['y'], 0).wanted).toBe(true);
  });
});

describe('受け手の合図の間隔', () => {
  it('変わったらすぐ、1 秒後にもう一度、その後は 3 秒ごと（1 秒刻みの見直し）', () => {
    const s = new WatchSignal();
    const sent: [number, boolean][] = [];
    for (let t = 0; t <= 14_000; t += 1000) {
      const on = t >= 8000;
      if (s.due(on, t)) sent.push([t, on]);
    }
    expect(sent).toEqual([[0, false], [1000, false], [4000, false], [7000, false], [8000, true], [9000, true], [12_000, true]]);
  });

  it('reset の後はすぐ送る', () => {
    const s = new WatchSignal();
    expect(s.due(true, 0)).toBe(true);
    expect(s.due(true, 100)).toBe(false);
    s.reset();
    expect(s.due(true, 200)).toBe(true);
  });
});
