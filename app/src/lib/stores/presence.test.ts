// @vitest-environment jsdom
// 開いている人の一覧: サーバーの session.presence が、カード（presence）とプラグインの session.viewers に届くまで。
// 開く・閉じるは本体のプラグインのホストを通し、チャットの経路（ChatTransport）だけを fake にする。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem, ChatTransport, SendOutcome } from '../transport/chat';
import type { User } from '../protocol/User';

vi.mock('../call/instance.svelte', () => ({ callApi: {} }));
// 同梱のプラグインは読まない
vi.mock('../plugins/core', () => ({ CORE_PLUGIN_IDS: [], coreManifest: () => null, coreSig: () => '', fetchCoreText: async () => '', isCorePlugin: () => false }));
vi.mock('../api', () => ({
  api: {
    plugins: async () => [],
    readMarkers: async () => [],
    session: async (id: string) => ({ id, plugin: 'watch', message_id: `m-${id}`, created_by: 'me', state: null, version: 1, card: { title: '', text: '' }, created_at: 0, updated_at: 0 }),
  },
}));

class FakeChat implements ChatTransport {
  private onItem: ((item: ChatItem) => void) | null = null;
  emits: unknown[] = [];
  async start(onItem: (item: ChatItem) => void): Promise<void> {
    this.onItem = onItem;
  }
  async send(): Promise<SendOutcome> {
    return { outcome: 'notSent', reason: 'x' };
  }
  async emit(event: unknown): Promise<void> {
    this.emits.push(event);
  }
  async reconnect(): Promise<void> {}
  async stop(): Promise<void> {}
  push(item: ChatItem) {
    this.onItem?.(item);
  }
}

const ME = { id: 'me', login_name: 'me', display_name: 'Me', avatar_url: null, created_at: 0 } as unknown as User;

/** session の view を 1 つ持つプラグイン */
const PLUGIN = `export default class extends disnans.Plugin {
  onload() { this.registerView('watch', () => ({ onOpen() {}, onClose() {} })); }
}`;

const flush = () => new Promise((r) => setTimeout(r, 0));
const originalURL = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };

let chat: FakeChat;
let loads = 0;
let presence: typeof import('./presence.svelte').presence;
let host: import('../plugins/host.svelte').PluginHost;
let generation: number;

const connect = async () => {
  chat.push({ kind: 'connected', generation: ++generation, me: ME, users: [ME] });
  await flush();
};
const list = (ids: string[], session = 's1') =>
  chat.push({ kind: 'event', generation, event: { type: 'session.presence', session_id: session, user_ids: ids } });

async function openView(session = 's1') {
  const runtime = host.runtime('watch')!;
  const handle = await runtime.mountView('watch', session, document.createElement('div'));
  const seen: string[][] = [];
  handle.session!.onViewers((ids) => seen.push(ids));
  return { handle, runtime, seen };
}

beforeEach(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // Blob の import は試験の環境でそのまま読めないので、中身を data: の URL にする。
  // 同じ URL のモジュールは使い回され、前の試験の disnans.Plugin を継承したままになるので、毎回変える
  URL.createObjectURL = () => `data:text/javascript,${encodeURIComponent(`${PLUGIN}\n// ${++loads}`)}`;
  URL.revokeObjectURL = () => {};
  vi.resetModules();
  const { client } = await import('./client.svelte');
  ({ presence } = await import('./presence.svelte'));
  const { PluginHost } = await import('../plugins/host.svelte');
  host = new PluginHost();
  host.dev = [{ folder: 'watch', stamp: '1', kind: 'plugin', manifest: { id: 'watch', name: 'Watch', version: '1.0.0', minApiVersion: 14 }, main: PLUGIN, styles: null, error: null }] as unknown as typeof host.dev;
  chat = new FakeChat();
  generation = 0;
  client.start(chat);
  host.start();
  presence.start();
  await connect();
  await host.reconcile();
});

afterEach(() => {
  URL.createObjectURL = originalURL.create;
  URL.revokeObjectURL = originalURL.revoke;
  vi.restoreAllMocks();
});

describe('開いている人の一覧', () => {
  it('開いたと通知し、届いた一覧をカードと session.viewers に出す', async () => {
    const { handle, seen } = await openView();
    expect(chat.emits).toContainEqual({ type: 'session.open', session_id: 's1' });
    list(['bob', 'me']);
    expect(presence.viewers('s1')).toEqual(['bob', 'me']);
    expect(handle.session!.viewers).toEqual(['bob', 'me']);
    list(['me']);
    expect(presence.viewers('s1')).toEqual(['me']);
    expect(seen).toEqual([['bob', 'me'], ['me']]);
  });

  it('閉じると一覧を消し、閉じる前に送られて後から届いた一覧は使わない', async () => {
    const { handle, seen } = await openView();
    list(['bob', 'me']);
    handle.close();
    expect(chat.emits).toContainEqual({ type: 'session.close', session_id: 's1' });
    expect(presence.viewers('s1')).toEqual([]);
    expect(handle.session!.viewers).toEqual([]);
    list(['bob', 'me']);
    expect(presence.viewers('s1')).toEqual([]);
    expect(handle.session!.viewers).toEqual([]);
    // 閉じた view の購読は、閉じた後には呼ばない分がない（消えたことは 1 回だけ届く）
    expect(seen).toEqual([['bob', 'me'], []]);
  });

  it('切れると一覧を消し、接続し直すともう一度開いたと通知して、一覧を受け取る', async () => {
    const { handle } = await openView();
    list(['bob', 'me']);
    chat.push({ kind: 'gap', generation, reason: 'disconnected' });
    expect(presence.viewers('s1')).toEqual([]);
    expect(handle.session!.viewers).toEqual([]);

    chat.emits.length = 0;
    chat.push({ kind: 'connecting', attempt: 1 });
    await connect();
    expect(chat.emits).toContainEqual({ type: 'session.open', session_id: 's1' });
    list(['me']);
    expect(presence.viewers('s1')).toEqual(['me']);
    expect(handle.session!.viewers).toEqual(['me']);
  });

  it('接続し直しても、閉じたものは開いたと通知しない', async () => {
    const { handle } = await openView();
    handle.close();
    chat.emits.length = 0;
    chat.push({ kind: 'gap', generation, reason: 'disconnected' });
    await connect();
    expect(chat.emits).toEqual([]);
  });

  it('プラグインを外すと閉じて、一覧を消す', async () => {
    await openView();
    list(['bob', 'me']);
    host.dev = [];
    await host.reconcile();
    expect(chat.emits).toContainEqual({ type: 'session.close', session_id: 's1' });
    expect(presence.viewers('s1')).toEqual([]);
  });
});
