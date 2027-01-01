import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem, ChatTransport, MessageDraft, SendOutcome } from '../transport/chat';

// Android: 復帰（visibilitychange→visible）とネットワーク変化（online）で chat_start（作り直し）。
// Windows/Linux では、これらの購読をしない。

class FakeChat implements ChatTransport {
  starts = 0;
  reconnects = 0;
  startHold: Promise<void> | null = null;
  /** 次の start を失敗させる（切れている状態を作る） */
  failNext = false;
  onItem: ((item: ChatItem) => void) | null = null;
  async start(onItem: (item: ChatItem) => void): Promise<void> {
    this.starts++;
    this.onItem = onItem;
    if (this.startHold) await this.startHold;
    if (this.failNext) {
      this.failNext = false;
      throw new Error('つながりません');
    }
  }
  async send(_d: MessageDraft): Promise<SendOutcome> {
    return { outcome: 'notSent', reason: 'x' };
  }
  async reconnect(): Promise<void> {
    this.reconnects++;
  }
  async stop(): Promise<void> {}
  async emit(): Promise<void> {}
}

class FakeSocket {
  static instances = 0;
  constructor() {
    FakeSocket.instances++;
  }
  close() {}
}

type Listener = () => void;

function env(ua: string, tauri: boolean) {
  const winL: Record<string, Listener[]> = {};
  const docL: Record<string, Listener[]> = {};
  const doc = {
    visibilityState: 'visible' as 'visible' | 'hidden',
    hasFocus: () => true,
    addEventListener(t: string, fn: Listener) {
      (docL[t] ??= []).push(fn);
    },
  };
  vi.stubGlobal('navigator', { userAgent: ua, platform: '' });
  vi.stubGlobal('window', {
    ...(tauri ? { __TAURI_INTERNALS__: {} } : {}),
    addEventListener(t: string, fn: Listener) {
      (winL[t] ??= []).push(fn);
    },
    location: { search: '' },
  });
  vi.stubGlobal('document', doc);
  vi.stubGlobal('WebSocket', FakeSocket);
  return {
    doc,
    fireWindow: (t: string) => (winL[t] ?? []).forEach((f) => f()),
    fireDoc: (t: string) => (docL[t] ?? []).forEach((f) => f()),
  };
}

const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 9) AppleWebKit/537.36 Chrome/120 Mobile Safari/537.36';
const LINUX_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36';

const flush = () => new Promise((r) => setTimeout(r, 0));
let client: typeof import('./client.svelte').client;

beforeEach(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }));
  vi.resetModules();
  FakeSocket.instances = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Android chat: resume and network change restart the chat (chat_start, not chat_reconnect)', () => {
  it('visible again after a long time in the background restarts the chat once, with no JS socket', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    client.start(chat);
    await flush();
    expect(chat.starts).toBe(1);
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    e.doc.visibilityState = 'hidden';
    e.fireDoc('visibilitychange');
    expect(chat.starts).toBe(1);
    now += 31_000;
    e.doc.visibilityState = 'visible';
    e.fireDoc('visibilitychange');
    await flush();
    expect(chat.starts).toBe(2);
    expect(chat.reconnects).toBe(0);
    expect(FakeSocket.instances).toBe(0);
  });

  it('after a restart, who is viewing a session comes from the new connection; the link is down meanwhile', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    client.start(chat);
    await flush();
    const me = { id: 'me', login_name: 'me', display_name: 'Me', avatar_url: null, created_at: 0 };
    chat.onItem!({ kind: 'connected', generation: 1, me, users: [me] });
    const link: boolean[] = [];
    const seen: string[][] = [];
    client.subscribeLink((up) => link.push(up));
    client.subscribe((ev) => {
      if (ev.type === 'session.presence') seen.push(ev.user_ids);
    });
    e.fireWindow('online');
    await flush();
    expect(link).toEqual([false]);
    chat.onItem!({ kind: 'connected', generation: 1, me, users: [me] });
    chat.onItem!({ kind: 'event', generation: 1, event: { type: 'session.presence', session_id: 's1', user_ids: ['me'] } });
    expect(link).toEqual([false, true]);
    expect(seen).toEqual([['me']]);
  });

  it('a quick switch away and back (under 30 s) keeps the connection and does not restart it (S2)', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    client.start(chat);
    await flush();
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    e.doc.visibilityState = 'hidden';
    e.fireDoc('visibilitychange');
    now += 5_000;
    e.doc.visibilityState = 'visible';
    e.fireDoc('visibilitychange');
    await flush();
    expect(chat.starts).toBe(1);
  });

  it('visible again restarts the chat when it is down (a failed start is retried at once, not after 30 s)', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    chat.failNext = true;
    client.start(chat);
    await flush();
    expect(chat.starts).toBe(1);
    e.doc.visibilityState = 'hidden';
    e.fireDoc('visibilitychange');
    e.doc.visibilityState = 'visible';
    e.fireDoc('visibilitychange');
    await flush();
    expect(chat.starts).toBe(2);
  });

  it('online restarts the chat (network change)', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    client.start(chat);
    await flush();
    e.fireWindow('online');
    await flush();
    expect(chat.starts).toBe(2);
  });

  it('does not start a second time while a start is still running', async () => {
    const e = env(ANDROID_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    let release!: () => void;
    chat.startHold = new Promise<void>((r) => (release = r));
    client.start(chat);
    e.fireWindow('online');
    e.doc.visibilityState = 'visible';
    e.fireDoc('visibilitychange');
    expect(chat.starts).toBe(1);
    release();
    await flush();
    expect(chat.starts).toBe(1);
  });

  it('Linux desktop: resume and online do not restart the chat (the desktop default is unchanged)', async () => {
    const e = env(LINUX_UA, true);
    ({ client } = await import('./client.svelte'));
    const chat = new FakeChat();
    client.start(chat);
    await flush();
    e.fireWindow('online');
    e.fireDoc('visibilitychange');
    await flush();
    expect(chat.starts).toBe(1);
  });

  it('Android UA outside Tauri (no Rust chat): nothing is started and no restart happens; the chat stays closed', async () => {
    const e = env(ANDROID_UA, false);
    ({ client } = await import('./client.svelte'));
    client.start(null);
    e.fireWindow('online');
    e.fireDoc('visibilitychange');
    expect(FakeSocket.instances).toBe(0);
    expect(client.status).toBe('closed');
  });
});
