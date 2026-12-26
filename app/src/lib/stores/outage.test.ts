// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Facts, Probe } from '../connectionCause';
import { LONG_MS, NOTICE_MS, Outage, RECHECK_MS, SHOW_MS, STEADY_MS, TRY_MS, type OutageDeps } from './outage.svelte';

const FACTS: Facts = { online: true, autoTime: true };

let visibility: DocumentVisibilityState = 'visible';
function setVisibility(state: DocumentVisibilityState): void {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

function start({ up = false, ready = true, probe = { kind: 'refused' } as Probe | null } = {}) {
  let link: (up: boolean) => void = () => {};
  const state = { up, ready, probe, facts: FACTS };
  const notify = vi.fn((_text: string, _action?: { label: string; run: () => void }) => 7);
  const dismiss = vi.fn();
  const check = vi.fn(async () => ({ probe: state.probe, facts: state.facts }));
  const fix = vi.fn();
  const reconnect = vi.fn();
  const deps: OutageDeps = {
    up: () => state.up,
    subscribe: (fn) => {
      link = fn;
      return () => {};
    },
    ready: () => state.ready,
    reconnect,
    server: () => null,
    check,
    notify,
    dismiss,
    fix,
    android: true,
  };
  const outage = new Outage();
  const stop = outage.start(deps);
  return {
    outage,
    state,
    notify,
    dismiss,
    check,
    fix,
    reconnect,
    stop,
    link: (value: boolean) => {
      state.up = value;
      link(value);
    },
    pass: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = 'visible';
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('切れている間の表示', () => {
  it('1.5 秒は何も出さず、「接続中」のあと、遅くとも 15 秒で原因を出す', async () => {
    const t = start();
    await t.pass(SHOW_MS - 1);
    expect(t.outage.stage).toBe('brief');
    expect(t.check).not.toHaveBeenCalled();
    await t.pass(1);
    expect(t.outage.stage).toBe('short');
    // A restart of the server looks the same: not named yet
    expect(t.outage.shown.view).toMatchObject({ title: '接続中', busy: true });
    await t.pass(LONG_MS - SHOW_MS);
    expect(t.outage.shown.view.title).toBe('サーバーが停止中');
    t.stop();
  });

  it('確かな原因は、15 秒を待たずに出す', async () => {
    const t = start({ probe: { kind: 'http', status: 401, reason: 'unknown_device', health: 'unknown' } });
    await t.pass(SHOW_MS);
    expect(t.outage.shown.view.title).toBe('サーバーがこのデバイスを確認できません');
    t.stop();
  });

  it('15 秒で通知を 1 回。戻ったら消し、30 秒つながるまでは増やさない', async () => {
    const t = start({ up: true });
    expect(t.outage.stage).toBeNull();
    t.link(false);
    await t.pass(LONG_MS - 1);
    expect(t.notify).not.toHaveBeenCalled();
    await t.pass(1);
    expect(t.notify).toHaveBeenCalledExactlyOnceWith('サーバーが停止中。サーバーの管理者にお問い合わせください', undefined);
    await t.pass(60_000);
    expect(t.notify).toHaveBeenCalledTimes(1);

    t.link(true);
    expect(t.outage.stage).toBeNull();
    expect(t.dismiss).toHaveBeenCalledExactlyOnceWith(7);

    // Cut again before the connection held: the same outage
    await t.pass(STEADY_MS - 1);
    t.link(false);
    await t.pass(LONG_MS);
    expect(t.outage.stage).toBe('long');
    expect(t.notify).toHaveBeenCalledTimes(1);

    t.link(true);
    await t.pass(STEADY_MS);
    t.link(false);
    await t.pass(LONG_MS);
    expect(t.notify).toHaveBeenCalledTimes(2);
    t.stop();
  });

  it('利用者が直せる原因は、通知に操作を付ける', async () => {
    const t = start();
    t.state.facts = { online: false, autoTime: true };
    await t.pass(LONG_MS);
    const [text, action] = t.notify.mock.calls[0]!;
    expect(text).toBe('オフライン');
    expect(action?.label).toBe('ネットワークの設定');
    action!.run();
    t.outage.act();
    expect(t.fix.mock.calls).toEqual([['network'], ['network']]);
    t.stop();
  });

  it('開いたとき（会話を受け取る前）は、通知しない', async () => {
    const t = start({ ready: false });
    await t.pass(60_000);
    expect(t.outage.stage).toBe('long');
    expect(t.notify).not.toHaveBeenCalled();
    t.stop();
  });

  it('画面が隠れている間は数えず、戻ってから 15 秒', async () => {
    const t = start({ up: true });
    t.link(false);
    await t.pass(10_000);
    setVisibility('hidden');
    await t.pass(60_000);
    expect(t.notify).not.toHaveBeenCalled();
    setVisibility('visible');
    await t.pass(LONG_MS - 1);
    expect(t.notify).not.toHaveBeenCalled();
    await t.pass(1);
    expect(t.notify).toHaveBeenCalledTimes(1);
    expect(NOTICE_MS).toBe(8_000);
    t.stop();
  });

  it('サーバーが応答するのに未接続なら、再接続する。その間は「接続中」', async () => {
    const t = start({ up: true });
    t.link(false);
    await t.pass(LONG_MS);
    expect(t.outage.shown.view.title).toBe('サーバーが停止中');
    expect(t.reconnect).not.toHaveBeenCalled();

    // The server came back: at once, not at the next try of the connection
    t.state.probe = { kind: 'reachable' };
    await t.pass(RECHECK_MS);
    expect(t.reconnect).toHaveBeenCalledTimes(1);
    expect(t.outage.shown.view).toMatchObject({ title: '接続中', busy: true });
    t.link(true);
    expect(t.outage.stage).toBeNull();
    t.stop();
  });

  it('開いた時の接続が 1 回失敗しても、原因を出さずに再接続する', async () => {
    const t = start({ ready: false, probe: { kind: 'reachable' } });
    await t.pass(SHOW_MS);
    expect(t.reconnect).toHaveBeenCalledTimes(1);
    expect(t.outage.shown.view.title).toBe('接続中');
    t.stop();
  });

  it('再接続してもつながらなければ、原因を出して通知する。試しは続ける', async () => {
    const t = start({ up: true, probe: { kind: 'reachable' } });
    t.link(false);
    await t.pass(SHOW_MS + TRY_MS - 1);
    expect(t.outage.shown.view.title).toBe('接続中');
    await t.pass(LONG_MS);
    expect(t.outage.shown.view.title).toBe('サーバーに接続できません');
    expect(t.notify).toHaveBeenCalledExactlyOnceWith('サーバーに接続できません。サーバーの管理者にお問い合わせください', undefined);
    const tries = t.reconnect.mock.calls.length;
    await t.pass(RECHECK_MS);
    expect(t.reconnect.mock.calls.length).toBe(tries + 1);
    expect(t.outage.shown.view.title).toBe('サーバーに接続できません');
    t.stop();
  });

  it('戻った後に返った、戻る前の調査は使わない', async () => {
    const t = start({ up: true });
    let answer: (value: { probe: Probe; facts: Facts }) => void = () => {};
    t.check.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    t.link(false);
    await t.pass(SHOW_MS);
    t.link(true);
    t.link(false);
    answer({ probe: { kind: 'dns' }, facts: FACTS });
    await t.pass(0);
    expect(t.outage.cause.view.title).toBe('接続中');
    t.stop();
  });
});
