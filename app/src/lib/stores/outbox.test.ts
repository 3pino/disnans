// A message is posted once and none is lost, whatever happens to the connection: the client over a fake server that
// keeps what was posted, can lose an answer or a request, restart, and be an older one that does not recognize a
// resent client_id. Edits, deletes and reactions reach the state asked for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../protocol/Message';
import type { ServerEvent } from '../protocol/ServerEvent';
import type { User } from '../protocol/User';
import type { ChatEmitEvent, ChatItem, ChatTransport, MessageDraft, SendOutcome } from '../transport/chat';

const ME: User = { id: 'me', login_name: 'me', display_name: 'Me', avatar_url: null, created_at: 0 };

/** What happens to one write: it arrives and is answered, or the connection goes before the answer or before it */
type Step = 'ok' | 'answer-lost' | 'request-lost' | 'held';

type Stored = Message & { clientId: string };

/** The server's data outlives its connections (a restart keeps it) */
class Server implements ChatTransport {
  dedupes = true;
  up = false;
  /** False: the history cannot be read */
  readable = true;
  stored: Stored[] = [];
  /** client_ids already posted, kept when the message is deleted */
  seen = new Set<string>();
  script: Step[] = [];
  held: (() => void)[] = [];
  writes: { clientId: string; resend: boolean }[] = [];
  emits: ChatEmitEvent[] = [];
  reconnects = 0;
  private generation = 0;
  private count = 0;
  private clock = 100;
  private onItem: ((item: ChatItem) => void) | null = null;

  async start(onItem: (item: ChatItem) => void): Promise<void> {
    this.onItem = onItem;
  }
  async reconnect(): Promise<void> {
    this.reconnects++;
  }
  async stop(): Promise<void> {}

  connect(): void {
    this.up = true;
    this.onItem?.({ kind: 'connected', generation: ++this.generation, me: ME, users: [ME], dedupesClientId: this.dedupes });
  }

  drop(): void {
    if (!this.up) return;
    this.up = false;
    this.onItem?.({ kind: 'gap', generation: this.generation, reason: 'disconnected' });
  }

  private push(event: ServerEvent): void {
    if (this.up) this.onItem?.({ kind: 'event', generation: this.generation, event });
  }

  private wire({ clientId, ...m }: Stored, withClientId = this.dedupes && !!clientId): Message {
    return structuredClone(withClientId ? { ...m, sent_client_id: clientId } : m);
  }

  history(before: string | null | undefined, limit: number): Message[] {
    if (!this.readable) throw new Error('unreadable');
    const all = this.stored.filter((m) => !before || m.id < before);
    return all.slice(-limit).map((m) => this.wire(m));
  }

  add(body: string, clientId = ''): Stored {
    const id = `m${String(++this.count).padStart(6, '0')}`;
    const m: Stored = {
      id, clientId, author_id: 'me', reply_to: null, reply_preview: null, body, attachments: [],
      reactions: [], created_at: this.count, edited_at: null, card: null, bot: null,
    };
    this.stored.push(m);
    return m;
  }

  async send(d: MessageDraft): Promise<SendOutcome> {
    if (!this.up || (d.resend && !this.dedupes)) return { outcome: 'notSent', reason: 'offline', offline: true };
    this.writes.push({ clientId: d.clientId, resend: !!d.resend });
    const lost: SendOutcome = { outcome: 'unknown', clientId: d.clientId, reason: { kind: 'disconnected' } };
    const step = this.script.shift() ?? 'ok';
    if (step === 'request-lost') {
      this.drop();
      return lost;
    }
    let m = this.dedupes ? this.stored.find((x) => x.clientId === d.clientId) : undefined;
    if (!m) {
      if (this.dedupes && this.seen.has(d.clientId)) {
        return { outcome: 'unknown', clientId: d.clientId, reason: { kind: 'serverError', code: 'message_deleted', message: 'x' } };
      }
      if (this.dedupes) this.seen.add(d.clientId);
      // An older server keeps no client_id: it does not know the message after an upgrade either
      m = this.add(d.body, this.dedupes ? d.clientId : '');
    }
    if (step === 'answer-lost') {
      this.drop();
      return lost;
    }
    if (step === 'held') await new Promise<void>((r) => this.held.push(r));
    return { outcome: 'confirmed', clientId: d.clientId, message: this.wire(m, false) };
  }

  async emit(event: ChatEmitEvent): Promise<void> {
    if (!this.up) throw { code: 'not_connected', message: 'x' };
    this.emits.push(event);
    const step = this.script.shift() ?? 'ok';
    if (step === 'request-lost') {
      this.drop();
      return;
    }
    if (step === 'answer-lost') this.up = false;
    this.apply(event);
    if (step === 'answer-lost') {
      this.up = true;
      this.drop();
    }
  }

  private apply(event: ChatEmitEvent): void {
    if (event.type !== 'message.edit' && event.type !== 'message.delete' && event.type !== 'reaction.add' && event.type !== 'reaction.remove') return;
    const m = this.stored.find((x) => x.id === event.message_id);
    if (!m) {
      this.push({ type: 'error', client_id: null, code: 'not_found', message: 'メッセージが見つかりません' });
      return;
    }
    if (event.type === 'message.edit') {
      m.body = event.body;
      m.edited_at = ++this.clock;
      this.push({ type: 'message.updated', message: this.wire(m, false) });
    } else if (event.type === 'message.delete') {
      this.stored = this.stored.filter((x) => x !== m);
      this.push({ type: 'message.deleted', message_id: m.id });
    } else {
      const others = m.reactions.filter((r) => r.emoji !== event.emoji);
      m.reactions = event.type === 'reaction.add' ? [...others, { emoji: event.emoji, user_ids: ['me'] }] : others;
      this.push({ type: 'reaction.updated', message_id: m.id, reactions: structuredClone(m.reactions) });
    }
  }

  bodies(): string[] {
    return this.stored.map((m) => m.body);
  }
}

let server: Server;
let client: typeof import('./client.svelte').client;
let ui: typeof import('./ui.svelte').ui;
let kept: typeof import('../updateRestart/messages');

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const pending = () => client.timeline().pending;
const shown = () => client.timeline().messages.map((m) => m.body);
const states = () => pending().map((p) => [p.body, p.failed ? 'failed' : p.unknown ? 'unknown' : 'sending']);
/** Every toast shown (they leave the screen by themselves) */
let toasted: string[] = [];
const toasts = () => toasted;

async function send(...bodies: string[]): Promise<void> {
  for (const body of bodies) {
    client.sendMessage({ body });
    await tick();
  }
}

async function connect(): Promise<void> {
  server.connect();
  await tick();
}

/** A new run of the app over the same server */
async function launch(): Promise<void> {
  vi.resetModules();
  ({ client } = await import('./client.svelte'));
  ({ ui } = await import('./ui.svelte'));
  kept = await import('../updateRestart/messages');
  toasted = [];
  const toast = ui.toast.bind(ui);
  vi.spyOn(ui, 'toast').mockImplementation((...args: Parameters<typeof toast>) => {
    toasted.push(args[0]);
    return toast(...args);
  });
  const { api } = await import('../api');
  vi.spyOn(api, 'messages').mockImplementation(async ({ before, limit }) => server.history(before, limit ?? 50));
  client.start(server);
  await connect();
  await client.timeline().load();
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal('window', { addEventListener() {}, location: { search: '' } });
  vi.stubGlobal('document', { addEventListener() {} });
  vi.stubGlobal('fetch', async () => new Response('[]', { status: 200 }));
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  server = new Server();
  await launch();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a message is posted once and is not lost', () => {
  it('when the connection goes just before the answer', async () => {
    server.script = ['answer-lost'];
    await send('a');
    expect(states()).toEqual([['a', 'sending']]);
    await connect();
    expect(server.bodies()).toEqual(['a']);
    expect(server.writes).toHaveLength(1);
    expect(shown()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });

  it('when the history cannot be read after it: written again, and the server posts it once', async () => {
    server.script = ['answer-lost'];
    await send('a');
    server.readable = false;
    await connect();
    expect(server.writes.map((w) => w.resend)).toEqual([false, true]);
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('when the request never arrives: written after the reconnect, in the order sent', async () => {
    server.script = ['request-lost'];
    await send('a', 'b', 'c');
    expect(server.bodies()).toEqual([]);
    expect(server.reconnects).toBeGreaterThan(0);
    await connect();
    expect(server.bodies()).toEqual(['a', 'b', 'c']);
    expect(shown()).toEqual(['a', 'b', 'c']);
    expect(pending()).toHaveLength(0);
  });

  it('when the server restarts again and again while they are written', async () => {
    server.drop();
    await send('a', 'b', 'c', 'd');
    server.script = ['request-lost', 'answer-lost', 'request-lost', 'answer-lost', 'answer-lost'];
    server.readable = false;
    for (let i = 0; i < 6; i++) await connect();
    expect(server.bodies()).toEqual(['a', 'b', 'c', 'd']);
    expect(pending()).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });

  it('when a reconnect and a new message meet a resend that is waiting for its answer', async () => {
    server.drop();
    await send('a', 'b');
    server.script = ['held'];
    await connect();
    // Lost events and another hello, while "a" has no answer yet
    await connect();
    await send('c');
    server.drop();
    await connect();
    expect(server.writes).toHaveLength(1);
    server.held.shift()!();
    await tick();
    expect(server.bodies()).toEqual(['a', 'b', 'c']);
    expect(server.writes).toHaveLength(3);
    expect(pending()).toHaveLength(0);
  });

  it('when the connection stays up and no answer comes: written again a little later', async () => {
    const send_ = server.send.bind(server);
    let silent = true;
    vi.spyOn(server, 'send').mockImplementation(async (d) => {
      const outcome = await send_(d);
      if (!silent) return outcome;
      silent = false;
      return { outcome: 'unknown', clientId: d.clientId, reason: { kind: 'timeout' } };
    });
    await send('a');
    expect(states()).toEqual([['a', 'sending']]);
    await tick(5_000);
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });
});

describe('after 60 seconds', () => {
  it('shows it as not sent, and takes it away when it turns out to be posted', async () => {
    server.script = ['answer-lost'];
    await send('a');
    await tick(59_000);
    expect(states()).toEqual([['a', 'sending']]);
    await tick(1_000);
    expect(states()).toEqual([['a', 'failed']]);
    expect(toasts()).toEqual([]);
    await connect();
    expect(server.writes).toHaveLength(1);
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
    expect(shown()).toEqual(['a']);
  });

  it('posts it once on "send again" even when the history does not show it', async () => {
    server.script = ['answer-lost'];
    await send('a');
    await tick(60_000);
    server.readable = false;
    await connect();
    expect(server.writes).toHaveLength(1);
    client.retry(pending()[0].client_id);
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('does not write by itself one that never arrived, until "send again"', async () => {
    server.script = ['request-lost'];
    await send('a');
    await tick(60_000);
    await connect();
    expect(server.writes).toHaveLength(1);
    client.retry(pending()[0].client_id);
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('drops one that was posted and deleted meanwhile', async () => {
    server.script = ['answer-lost'];
    await send('a');
    server.stored = [];
    await connect();
    expect(server.writes).toHaveLength(2);
    expect(server.bodies()).toEqual([]);
    expect(pending()).toHaveLength(0);
    expect(toasts()).toEqual([]);
  });
});

describe('a server that does not recognize a resent client_id', () => {
  beforeEach(async () => {
    server.dedupes = false;
    server.drop();
    await connect();
  });

  it('is not written to again after a lost answer: the message is shown as unknown', async () => {
    server.script = ['answer-lost'];
    await send('a');
    await connect();
    await tick(120_000);
    expect(server.writes).toHaveLength(1);
    expect(states()).toEqual([['a', 'unknown']]);
    expect(toasts()).toEqual([]);
  });

  it('gets what was never written after the reconnect', async () => {
    server.drop();
    await send('a');
    await connect();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('is not written to again when the server was a newer one at the first write', async () => {
    server.dedupes = true;
    server.drop();
    await connect();
    server.script = ['answer-lost'];
    await send('a');
    server.dedupes = false;
    await connect();
    expect(server.writes).toHaveLength(1);
    expect(states()).toEqual([['a', 'unknown']]);
  });

  it('gets a refused message again on "send again"', async () => {
    const send_ = server.send.bind(server);
    vi.spyOn(server, 'send').mockImplementationOnce(async (d) => ({ outcome: 'rejected', clientId: d.clientId, code: 'body_too_long', message: 'x' }));
    await send('a');
    expect(states()).toEqual([['a', 'failed']]);
    vi.mocked(server.send).mockImplementation(send_);
    client.retry(pending()[0].client_id);
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('is not trusted with what was written to it, after it was upgraded', async () => {
    server.script = ['answer-lost'];
    await send('a');
    server.dedupes = true;
    await connect();
    expect(server.writes).toHaveLength(1);
    expect(states()).toEqual([['a', 'unknown']]);
  });
});

describe('across an update and a restart', () => {
  /** Saves as the update does, starts a new run, and restores */
  async function restart(): Promise<void> {
    const saved = JSON.stringify(kept.keptMessages(pending()));
    await launch();
    for (const m of kept.restoredMessages(JSON.parse(saved), pending())) client.timeline().addPending(m);
    client.resumeSends();
    await tick();
  }

  it('goes on sending what waited, once each', async () => {
    server.script = ['answer-lost'];
    await send('posted', 'never written');
    server.readable = false;
    await restart();
    expect(server.bodies()).toEqual(['posted', 'never written']);
    expect(pending()).toHaveLength(0);
  });

  it('leaves what was not sent to the user', async () => {
    server.drop();
    await send('a');
    await tick(60_000);
    await restart();
    expect(states()).toEqual([['a', 'failed']]);
    expect(server.writes).toHaveLength(0);
  });

  it('does not write again what an older server may have got', async () => {
    server.dedupes = false;
    server.drop();
    await connect();
    server.script = ['answer-lost'];
    await send('a');
    server.dedupes = true;
    await restart();
    expect(states()).toEqual([['a', 'unknown']]);
    expect(server.writes).toHaveLength(1);
  });

  it('keeps what a version without "resend" saved as it was', async () => {
    const old = { client_id: 'c-old', author_id: 'me', body: 'a', reply_to: null, reply_preview: null, created_at: 1, silent: false };
    for (const m of kept.restoredMessages([{ ...old, unknown: true }], pending())) client.timeline().addPending(m);
    client.resumeSends();
    await tick(120_000);
    expect(states()).toEqual([['a', 'unknown']]);
    expect(server.writes).toHaveLength(0);
  });
});

describe('edits, deletes and reactions', () => {
  let target: () => Message;

  beforeEach(async () => {
    server.add('old');
    server.drop();
    await connect();
    target = () => client.timeline().messages[0];
    expect(shown()).toEqual(['old']);
  });

  it('are written after the reconnect when made while disconnected', async () => {
    server.drop();
    client.editMessage(target(), 'new');
    client.toggleReaction(target(), '👍');
    expect(server.emits).toHaveLength(0);
    await connect();
    expect(server.emits.map((e) => e.type)).toEqual(['message.edit', 'reaction.add']);
    expect(shown()).toEqual(['new']);
    expect(server.stored[0].reactions).toEqual([{ emoji: '👍', user_ids: ['me'] }]);
    await tick(120_000);
    expect(toasts()).toEqual([]);
  });

  it('are not written again when the server already has what was asked', async () => {
    server.script = ['answer-lost'];
    client.editMessage(target(), 'new');
    await tick();
    await connect();
    await tick(120_000);
    expect(server.emits).toHaveLength(1);
    expect(shown()).toEqual(['new']);
    expect(toasts()).toEqual([]);
  });

  it('are written again when they never arrived', async () => {
    server.script = ['request-lost'];
    client.editMessage(target(), 'new');
    await tick();
    await connect();
    expect(server.emits).toHaveLength(2);
    expect(server.bodies()).toEqual(['new']);
  });

  it('write the later of two edits when the first arrived and the second did not', async () => {
    server.script = ['answer-lost', 'request-lost'];
    client.editMessage(target(), 'first');
    await tick();
    client.editMessage(target(), 'second');
    await connect();
    await connect();
    expect(server.bodies()).toEqual(['second']);
  });

  it('leave an edit made later by another device', async () => {
    server.drop();
    client.editMessage(target(), 'mine');
    server.stored[0].body = 'theirs';
    server.stored[0].edited_at = 999;
    await connect();
    expect(server.emits).toHaveLength(0);
    expect(shown()).toEqual(['theirs']);
  });

  it('take a delete whose answer was lost as done', async () => {
    server.script = ['answer-lost'];
    client.deleteMessage(target());
    await tick();
    await connect();
    await tick(120_000);
    expect(server.emits).toHaveLength(1);
    expect(shown()).toEqual([]);
    expect(toasts()).toEqual([]);
  });

  it('take "not found" for a delete as done', async () => {
    server.stored = [];
    client.deleteMessage(target());
    await tick();
    expect(shown()).toEqual([]);
    await tick(120_000);
    expect(toasts()).toEqual([]);
  });

  it('end with the last of two presses of a reaction', async () => {
    server.drop();
    client.toggleReaction(target(), '👍');
    client.toggleReaction(target(), '👍');
    await connect();
    expect(server.emits.map((e) => e.type)).toEqual([]);
    expect(server.stored[0].reactions).toEqual([]);
  });

  it('are given up after 60 seconds, telling the user and showing what was there', async () => {
    server.drop();
    client.editMessage(target(), 'new');
    expect(shown()).toEqual(['new']);
    await tick(60_000);
    expect(toasts()).toEqual(['送信できませんでした']);
    expect(shown()).toEqual(['old']);
    await connect();
    expect(server.emits).toHaveLength(0);
  });

  it('are confirmed by what the server has when events were skipped', async () => {
    vi.spyOn(server, 'emit').mockImplementationOnce(async () => {
      server.stored[0].body = 'new';
      server.stored[0].edited_at = 999;
    });
    client.editMessage(target(), 'new');
    await tick();
    (server as unknown as { onItem(i: ChatItem): void }).onItem({ kind: 'gap', generation: 2, reason: 'lagged' });
    await tick(120_000);
    expect(shown()).toEqual(['new']);
    expect(toasts()).toEqual([]);
  });

  it('show the reason and the old body when the server refuses an edit', async () => {
    vi.spyOn(server, 'emit').mockImplementation(async () => {});
    client.editMessage(target(), 'x'.repeat(10));
    await tick();
    client.send({ type: 'session.emit', session_id: 's', name: 'n', payload: null });
    (server as unknown as { push(e: ServerEvent): void }).push({ type: 'error', client_id: null, code: 'body_too_long', message: '本文が長すぎます' });
    await tick(120_000);
    expect(shown()).toEqual(['old']);
    expect(toasts()).not.toContain('送信できませんでした');
    expect(toasts()).toHaveLength(1);
  });
});
