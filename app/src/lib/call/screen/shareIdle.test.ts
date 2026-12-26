// @vitest-environment jsdom
// 見ている人がいないときは送らない（screen.watch）: 本物の共有の状態を人数分作り、偽の中継でつないで確認する。
// 取得は Linux の形（画像を受けて JS が送る）。OS の画面・通話の実物は使わない。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenShareStore } from './store.svelte';
import type { ScreenCallPort, ScreenCapturePort, ScreenFrame } from './types';

/** 中継の片道の時間（ミリ秒） */
const LATENCY_MS = 100;

type Peer = {
  id: string;
  store: ScreenShareStore;
  call: ScreenCallPort & { listed: boolean };
  emitted: { at: number; name: string; payload: unknown }[];
  /** この相手からの送信を捨てる（名前） */
  drop: Set<string>;
  capture: FakeCapture;
  /** デスクトップの窓の表示（Rust からの通知） */
  window: (shown: boolean) => void;
};

/** 画面の取得。moving なら 200ms ごとに違う画像、静止なら 5 秒ごとに同じ画像を渡す。止めている間は何も渡さない */
class FakeCapture implements ScreenCapturePort {
  supported = true;
  supportsCallRelay = false;
  paused = false;
  moving = false;
  private picture = 0;
  private onFrame: ((f: ScreenFrame) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private last = 0;
  get image(): string { return `/9j/${String(this.picture).padStart(8, '0')}`; }
  private deliver(): void {
    this.last = Date.now();
    this.onFrame?.({ data: this.image, mime: 'image/jpeg', width: 2, height: 2 });
  }
  start = vi.fn(async (_opts: unknown, onFrame: (f: ScreenFrame) => void) => {
    this.onFrame = onFrame;
    this.paused = false;
    this.deliver();
    this.timer = setInterval(() => {
      if (this.moving) this.picture++;
      if (!this.paused && (this.moving || Date.now() - this.last >= 5000)) this.deliver();
    }, 200);
  });
  update = vi.fn(async (patch: { paused?: boolean }) => {
    if (patch.paused === undefined) return;
    this.paused = patch.paused;
    // 再開すると、いまの画面を作り直す（Linux の取得と同じ）
    if (!this.paused) this.deliver();
  });
  stop = vi.fn(async () => { if (this.timer) clearInterval(this.timer); this.timer = null; });
  snapshot = vi.fn();
  /** 画面が 1 回変わる */
  change(): void {
    this.picture++;
    if (!this.paused) this.deliver();
  }
}

let peers: Peer[] = [];
let started = 0;
/** 中継にいるが、何も返さない相手（screen.watch を知らない古い版） */
let oldPeers: string[] = [];

function participantsFor(id: string) {
  return [id, ...peers.map((p) => p.id).filter((p) => p !== id), ...oldPeers].map((peer) => ({ peer, userId: `u-${peer}`, self: peer === id }));
}

function join(id: string): Peer {
  const emitted: Peer['emitted'] = [];
  const drop = new Set<string>();
  const call = {
    joined: true, listed: true, myPeer: id, bufferedAmount: 0,
    get participants() { return participantsFor(id); },
    emit: (name: string, payload: unknown) => {
      emitted.push({ at: Date.now() - started, name, payload });
      if (drop.has(name)) return;
      const copy = JSON.parse(JSON.stringify(payload));
      setTimeout(() => {
        for (const other of peers) if (other.id !== id) other.store.onEvent(name, { peer: id, userId: `u-${id}`, payload: copy });
      }, LATENCY_MS);
    },
  };
  const capture = new FakeCapture();
  let window: Peer['window'] = () => {};
  const store = new ScreenShareStore({
    call, capture, toast: vi.fn(), now: () => Date.now(),
    settings: { value: { fps: 5, quality: 'p720', color: 'full' }, patch: vi.fn(), subscribe: () => () => {} },
    watchWindow: (run) => { window = run; return () => {}; },
  });
  const peer = { id, store, call, emitted, drop, capture, window: (shown: boolean) => window(shown) };
  peers.push(peer);
  for (const p of peers) p.store.onCallChange();
  return peer;
}

const run = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const frames = (p: Peer, from = 0) => p.emitted.filter((e) => e.name === 'screen.frame' && e.at >= from);
const since = () => Date.now() - started;
/** 受け手が表示している画像（base64） */
const shown = (viewer: Peer) => viewer.store.sharers[0]?.dataUrl?.split(',')[1] ?? null;
/** 通話の画面の映像の列を開く */
const look = (p: Peer) => p.store.showVideo({ remote: true, local: false });
const hidden = (value: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value });
  document.dispatchEvent(new Event('visibilitychange'));
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'info').mockImplementation(() => {});
  started = Date.now();
  peers = [];
  oldPeers = [];
});
afterEach(() => {
  for (const p of peers) p.store.dispose();
  hidden('visible');
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function sharing(moving = true) {
  const sharer = join('sharer');
  const a = join('a');
  const b = join('b');
  await run(1000);
  sharer.capture.moving = moving;
  await sharer.store.toggleScreen();
  return { sharer, a, b };
}

describe('だれも見ていないときは送らない', () => {
  it('だれも見ていなければ screen.frame は 0 件。共有中の通知は続き、取得も画像にするのを止める', async () => {
    const { sharer, a } = await sharing();
    await run(2000);
    const from = since();
    await run(60_000);
    expect(frames(sharer, from)).toHaveLength(0);
    expect(sharer.emitted.filter((e) => e.name === 'screen.state' && e.at >= from).length).toBeGreaterThanOrEqual(15);
    expect(sharer.capture.paused).toBe(true);
    expect(a.store.sharers).toHaveLength(1);
  });

  it.each([['動く画面', true], ['静止した画面', false]])('見始めて 2 秒以内に画像が出る（%s）', async (_name, moving) => {
    const { sharer, a } = await sharing(moving);
    await run(30_000);
    // 見ていない間に画面が変わる（取得は止まっている）
    sharer.capture.change();
    const from = since();
    look(a);
    await run(2000);
    expect(sharer.capture.paused).toBe(false);
    expect(frames(sharer, from).length).toBeGreaterThan(0);
    // 静止なら今の画面そのもの、動いていれば見始めた後の画面
    if (moving) expect(shown(a)! >= (frames(sharer, from)[0].payload as { d: string }).d).toBe(true);
    else expect(shown(a)).toBe(sharer.capture.image);
  });

  it('1 人が見ている静止画面を別の人が見始めても、2 秒以内に画像が出る', async () => {
    const { sharer, a, b } = await sharing(false);
    look(a);
    await run(20_000);
    sharer.capture.change();
    await run(10_000);
    look(b);
    await run(2000);
    expect(shown(b)).toBe(sharer.capture.image);
  });

  it('全員が見るのをやめると、10 秒ほどで止まる', async () => {
    const { sharer, a, b } = await sharing();
    const va = look(a);
    const vb = look(b);
    await run(20_000);
    va.remove();
    await run(20_000);
    expect(frames(sharer, since() - 2000).length).toBeGreaterThan(0);
    vb.remove();
    const left = since();
    await run(30_000);
    expect(frames(sharer, left + 12_000)).toHaveLength(0);
    expect(frames(sharer, left).some((e) => e.at > left + 7000)).toBe(true);
  });

  it('screen.watch を送らない版が 1 人でもいれば、今までどおり送る（静止中は 5 秒ごと）', async () => {
    oldPeers = ['old'];
    const { sharer } = await sharing(false);
    await run(2000);
    const from = since();
    await run(60_000);
    expect(frames(sharer, from)).toHaveLength(12);
    expect(sharer.capture.paused).toBe(false);
  });

  it('対応した版だけで見ている静止画面は、2 秒後に 1 回、その後は 30 秒ごと', async () => {
    const { sharer, a, b } = await sharing(false);
    look(a);
    look(b);
    await run(10_000);
    const from = since();
    sharer.capture.change();
    await run(63_000);
    expect(frames(sharer, from).map((e) => e.at - from)).toEqual([0, 2000, 32_000, 62_000]);
  });

  it('合図が届かなくなったら、10 秒ほどで送りに戻る', async () => {
    const { sharer, a, b } = await sharing();
    await run(20_000);
    expect(frames(sharer, since() - 5000)).toHaveLength(0);
    a.drop.add('screen.watch');
    const from = since();
    await run(12_000);
    expect(frames(sharer, from).length).toBeGreaterThan(0);
    expect(b.emitted.some((e) => e.name === 'screen.watch' && e.at >= from)).toBe(true);
  });

  it('送り手がつなぎ直した直後は送り、合図が届けば止まる', async () => {
    const { sharer } = await sharing();
    await run(20_000);
    sharer.call.listed = false;
    sharer.store.onCallChange();
    await run(3000);
    const from = since();
    sharer.call.listed = true;
    // 相手の合図を止めて、直後の送りを確認する
    for (const p of peers) if (p !== sharer) p.drop.add('screen.watch');
    sharer.store.onCallChange();
    await run(2000);
    expect(frames(sharer, from).length).toBeGreaterThan(0);
    for (const p of peers) p.drop.clear();
    await run(10_000);
    expect(frames(sharer, since() - 5000)).toHaveLength(0);
  });

  it('自分のプレビューを表示している間は、送らずに取得を続ける', async () => {
    const { sharer } = await sharing();
    const own = sharer.store.showVideo({ remote: false, local: true });
    await run(20_000);
    const from = since();
    const before = sharer.store.localFrame?.data;
    await run(5000);
    expect(frames(sharer, from)).toHaveLength(0);
    expect(sharer.capture.paused).toBe(false);
    expect(sharer.store.localFrame?.data).not.toBe(before);
    own.remove();
    await run(2000);
    expect(sharer.capture.paused).toBe(true);
  });

  it('見る側の画面が裏にある間は「見ていない」を送り、戻ると 2 秒以内に画像が出る', async () => {
    const { sharer, a } = await sharing(false);
    peers.find((p) => p.id === 'b')!.store.dispose();
    peers = peers.filter((p) => p.id !== 'b');
    sharer.store.onCallChange();
    a.store.onCallChange();
    look(a);
    await run(20_000);
    hidden('hidden');
    await run(30_000);
    const from = since();
    await run(30_000);
    expect(frames(sharer, from)).toHaveLength(0);
    sharer.capture.change();
    hidden('visible');
    await run(2000);
    expect(shown(a)).toBe(sharer.capture.image);
  });

  it('見る側の窓をトレイに格納・最小化すると（ページは表示中のまま）送られなくなり、戻すと 2 秒以内に画像が出る', async () => {
    const { sharer, a, b } = await sharing(false);
    look(a);
    await run(20_000);
    a.window(false);
    await run(30_000);
    expect(document.visibilityState).toBe('visible');
    const from = since();
    await run(30_000);
    expect(frames(sharer, from)).toHaveLength(0);
    sharer.capture.change();
    a.window(true);
    await run(2000);
    expect(shown(a)).toBe(sharer.capture.image);
    expect(b.emitted.some((e) => e.name === 'screen.watch')).toBe(true);
  });

  it('共有する側の窓が隠れて、見る人もいなければ、自分のプレビューの取得も止める', async () => {
    const { sharer } = await sharing();
    sharer.store.showVideo({ remote: false, local: true });
    await run(20_000);
    expect(sharer.capture.paused).toBe(false);
    sharer.window(false);
    await run(2000);
    expect(sharer.capture.paused).toBe(true);
    sharer.window(true);
    await run(2000);
    expect(sharer.capture.paused).toBe(false);
  });

  it('自分のプレビューを表示中に見始められても、同じ画像を 2 回送らない', async () => {
    const { sharer, a } = await sharing(false);
    sharer.store.showVideo({ remote: false, local: true });
    await run(20_000);
    const from = since();
    look(a);
    await run(1500);
    expect(frames(sharer, from)).toHaveLength(1);
  });

  it('10 秒途切れて一覧から外れた共有者が戻ると、静止画面でもすぐ画像が出る（問い合わせる）', async () => {
    const { sharer, a } = await sharing(false);
    look(a);
    // 静止画面の定期再送（30 秒ごと）が重ならない時刻に途切れさせる
    await run(6000);
    // 共有者からの受信が途切れる（見る側の合図は届く）
    sharer.drop.add('screen.state').add('screen.frame');
    await run(12_000);
    expect(a.store.sharers).toHaveLength(0);
    sharer.drop.clear();
    // 次の生存通知（3 秒ごと）で一覧に戻る
    await run(3200);
    expect(a.store.sharers).toHaveLength(1);
    await run(2500);
    expect(shown(a)).toBe(sharer.capture.image);
  });

  it('変化の画像が届きかけで止まったら、問い合わせて取り直す', async () => {
    const { sharer, a } = await sharing(false);
    look(a);
    await run(20_000);
    const before = shown(a);
    // 変化の画像と 2 秒後の再送は、先頭のかけらだけが届く
    sharer.drop.add('screen.frame');
    sharer.capture.change();
    await run(2500);
    sharer.drop.clear();
    a.store.onEvent('screen.frame', { peer: 'sharer', userId: 'u-sharer', payload: { f: Date.now(), i: 0, n: 2, d: '/9j/' } });
    expect(shown(a)).toBe(before);
    await run(4500);
    expect(shown(a)).toBe(sharer.capture.image);
  });

  it('共有していない人どうしは、合図を送らない', async () => {
    const a = join('a');
    const b = join('b');
    look(a);
    look(b);
    await run(20_000);
    expect([...a.emitted, ...b.emitted].filter((e) => e.name === 'screen.watch')).toHaveLength(0);
  });
});
