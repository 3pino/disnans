import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppError } from './errors';
import { RETRY_MS, ServerMove } from './serverMove';

const B = 'http://b:8100/disnans';
const C = 'http://c:8100/disnans';

function setup() {
  const state = { latest: B as string | null, failure: null as Error | null };
  const commit = vi.fn();
  const restart = vi.fn();
  const notify = vi.fn((_text: string, _retry: () => void) => 3);
  const dismiss = vi.fn();
  const keep = vi.fn(async () => {
    if (state.failure) throw state.failure;
    return commit;
  });
  const move = new ServerMove({ latest: () => state.latest, keep, restart, notify, dismiss });
  return { state, commit, restart, notify, dismiss, keep, move, pass: (ms: number) => vi.advanceTimersByTimeAsync(ms) };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('サーバーの切り替え', () => {
  it('保存できたら、すぐ読み込み直す', async () => {
    const t = setup();
    t.move.to(B);
    await t.pass(0);
    expect(t.restart).toHaveBeenCalledExactlyOnceWith(B, t.commit);
    expect(t.notify).not.toHaveBeenCalled();
  });

  it('保存できない間は、理由を 1 回通知して、繰り返す', async () => {
    const t = setup();
    t.state.failure = new AppError('アップロード中');
    t.move.to(B);
    await t.pass(RETRY_MS * 3);
    expect(t.notify).toHaveBeenCalledExactlyOnceWith('サーバーを切り替えられません: アップロード中', expect.any(Function));
    expect(t.restart).not.toHaveBeenCalled();

    t.state.failure = null;
    await t.pass(RETRY_MS);
    expect(t.restart).toHaveBeenCalledExactlyOnceWith(B, t.commit);
  });

  it('アプリの文ではない例外の文は、画面に出さない', async () => {
    const t = setup();
    t.state.failure = new Error('A draft was not saved');
    t.move.to(B);
    await t.pass(0);
    expect(t.notify.mock.calls[0]![0]).toBe('サーバーを切り替えられません: 保存できません');
  });

  it('再試行を押してまた失敗したら、出し直す', async () => {
    const t = setup();
    t.state.failure = new AppError('コマンドの実行中');
    t.move.to(B);
    await t.pass(0);
    t.notify.mock.calls[0]![1]();
    await t.pass(0);
    expect(t.notify).toHaveBeenCalledTimes(2);
  });

  it('待つ間にアドレスが戻ったら、やめる', async () => {
    const t = setup();
    t.state.failure = new AppError('アップロード中');
    t.move.to(B);
    await t.pass(0);
    t.state.latest = 'http://a:8100/disnans';
    t.state.failure = null;
    await t.pass(RETRY_MS);
    expect(t.restart).not.toHaveBeenCalled();
    expect(t.dismiss).toHaveBeenCalledExactlyOnceWith(3);
  });

  it('保存の間に別のアドレスになったら、そちらに切り替える', async () => {
    const t = setup();
    let done: () => void = () => {};
    t.keep.mockImplementationOnce(() => new Promise((resolve) => (done = () => resolve(t.commit))));
    t.move.to(B);
    t.state.latest = C;
    t.move.to(C);
    done();
    await t.pass(0);
    expect(t.restart).toHaveBeenCalledExactlyOnceWith(C, t.commit);
  });
});
