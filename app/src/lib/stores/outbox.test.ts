// A message is posted once and none is lost, whatever happens to the connection: the client over a fake server that
// keeps what was posted, can lose an answer or a request, restart, and be an older one that does not recognize a
// resent client_id. Edits, deletes and reactions reach the state asked for.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Message } from '../protocol/Message';
import type { ServerEvent } from '../protocol/ServerEvent';
import type { User } from '../protocol/User';
import type { ChatEmitEvent, ChatItem, ChatTransport, MessageDraft, SendOutcome } from '../transport/chat';

const ME: User = { id: 'me', login_name: 'me', display_name: 'Me', avatar_url: null, created_at: 0 };
const CAROL: User = { ...ME, id: 'carol', login_name: 'carol', display_name: 'Carol' };

/** What the device keeps, across the runs of the app */
const device = vi.hoisted(() => new Map<string, string>());
/** True: what the device keeps cannot be read */
const broken = vi.hoisted(() => ({ read: false }));
vi.mock('./unsent', () => ({
  unsentStore: {
    load: async (owner: string) => {
      if (broken.read) throw new Error('unreadable');
      return JSON.parse(device.get(owner) ?? '{"messages":[],"ops":[]}');
    },
    save: (owner: string, value: { messages: unknown[]; ops: unknown[] }) => {
      if (value.messages.length > 0 || value.ops.length > 0) device.set(owner, JSON.stringify(value));
      else device.delete(owner);
    },
  },
}));

/** What happens to one write: it arrives and is answered, or the connection goes before the answer or before it */
type Step = 'ok' | 'answer-lost' | 'request-lost' | 'held';

type Stored = Message & { clientId: string };

/** The server's data outlives its connections (a restart keeps it) */
class Server implements ChatTransport {
  dedupes = true;
  /** Who the next connection is */
  me = ME;
  /** The uploads that are there */
  files = new Set<string>();
  cancelScript: Step[] = [];
  up = false;
  /** False: the history cannot be read */
  readable = true;
  stored: Stored[] = [];
  /** client_ids already posted, kept when the message is deleted */
  seen = new Set<string>();
  script: Step[] = [];
  held: (() => void)[] = [];
  writes: { clientId: string; resend: boolean; attachmentIds: string[] }[] = [];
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
    this.onItem?.({ kind: 'connected', generation: ++this.generation, me: this.me, users: [this.me], dedupesClientId: this.dedupes });
  }

  drop(): void {
    if (!this.up) return;
    this.up = false;
    this.onItem?.({ kind: 'gap', generation: this.generation, reason: 'disconnected' });
  }

  private push(event: ServerEvent): void {
    if (this.up) this.onItem?.({ kind: 'event', generation: this.generation, event });
  }

  private wire({ clientId, ...m }: Stored, withClientId = this.dedupes && !!clientId && m.author_id === this.me.id): Message {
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
      id, clientId, author_id: this.me.id, reply_to: null, reply_preview: null, body, attachments: [],
      reactions: [], created_at: this.count, edited_at: null, card: null, bot: null,
    };
    this.stored.push(m);
    return m;
  }

  async send(d: MessageDraft): Promise<SendOutcome> {
    if (!this.up || (d.resend && !this.dedupes)) return { outcome: 'notSent', reason: 'offline', offline: true };
    this.writes.push({ clientId: d.clientId, resend: !!d.resend, attachmentIds: d.attachmentIds });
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
      if (d.attachmentIds.some((id) => !this.files.has(id))) {
        return { outcome: 'rejected', clientId: d.clientId, code: 'invalid_attachment', message: 'x' };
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

  /** `POST /api/messages/cancel` */
  async cancel(clientId: string): Promise<{ posted: boolean }> {
    const lost = { code: 'network', message: 'x' };
    if (!this.up) throw lost;
    const step = this.cancelScript.shift() ?? 'ok';
    if (step === 'request-lost') throw lost;
    const posted = this.stored.some((m) => m.clientId === clientId);
    this.seen.add(clientId);
    if (step === 'answer-lost') throw lost;
    if (step === 'held') await new Promise<void>((r) => this.held.push(r));
    return { posted };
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
  vi.spyOn(api, 'cancelSend').mockImplementation(async (clientId) => server.cancel(clientId));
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
  device.clear();
  broken.read = false;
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

/** The app quits (or is ended), and is started again `minutes` later */
async function restart(minutes = 0): Promise<void> {
  // Nothing of the run that ended goes on. Clearing the timers also turns the clock back, so it is read first
  const now = Date.now();
  vi.clearAllTimers();
  vi.setSystemTime(now + minutes * 60_000);
  server.up = false;
  await launch();
}

describe('across a restart', () => {
  it('goes on sending what waited, once each', async () => {
    server.script = ['answer-lost'];
    await send('posted', 'never written');
    server.readable = false;
    await restart();
    expect(server.bodies()).toEqual(['posted', 'never written']);
    expect(pending()).toHaveLength(0);
    expect(device.size).toBe(0);
  });

  it('sends what was asked for while offline, when the app is started again within 10 minutes', async () => {
    server.drop();
    await send('a', 'b');
    await restart(9);
    expect(server.bodies()).toEqual(['a', 'b']);
    expect(shown()).toEqual(['a', 'b']);
    expect(pending()).toHaveLength(0);
  });

  it('does not send by itself what was asked for longer ago, and offers "send again"', async () => {
    server.drop();
    await send('a');
    await restart(11);
    expect(states()).toEqual([['a', 'failed']]);
    await tick(120_000);
    expect(server.writes).toHaveLength(0);
    client.retry(pending()[0].client_id);
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('counts the 10 minutes from the last "send again"', async () => {
    server.drop();
    await send('a');
    await restart(11);
    server.drop();
    client.retry(pending()[0].client_id);
    await restart(9);
    expect(server.bodies()).toEqual(['a']);
  });

  it('keeps what was not sent, however often it is started', async () => {
    server.drop();
    await send('a');
    await tick(60_000);
    await restart();
    await restart(24 * 60);
    expect(states()).toEqual([['a', 'failed']]);
    expect(server.writes).toHaveLength(0);
  });

  it('leaves what is kept alone when it cannot be read, and takes it up once it can', async () => {
    server.drop();
    await send('a');
    broken.read = true;
    await restart();
    expect(pending()).toHaveLength(0);
    await send('b');
    broken.read = false;
    server.drop();
    await connect();
    expect(server.bodies()).toEqual(['b', 'a']);
    expect(device.size).toBe(0);
  });

  it('shows nothing for what was posted before the app ended', async () => {
    server.script = ['held'];
    await send('a');
    await restart(60);
    expect(pending()).toHaveLength(0);
    expect(shown()).toEqual(['a']);
    expect(server.writes).toHaveLength(1);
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
    await restart(60);
    expect(states()).toEqual([['a', 'unknown']]);
    expect(server.writes).toHaveLength(1);
  });

  it('keeps what a released version put into an update as it was, from then on on the device', async () => {
    const old = { client_id: 'c-old', author_id: 'me', body: 'a', reply_to: null, reply_preview: null, created_at: 1, silent: false };
    for (const m of kept.restoredMessages([{ ...old, unknown: true }], pending())) client.timeline().addPending(m);
    await tick(120_000);
    await restart();
    expect(states()).toEqual([['a', 'unknown']]);
    expect(server.writes).toHaveLength(0);
  });

  it('writes the edits, deletes and reactions that were not confirmed', async () => {
    server.add('edit me');
    server.add('delete me');
    await client.timeline().load();
    server.drop();
    const [first, second] = client.timeline().messages;
    client.editMessage(first, 'edited');
    client.deleteMessage(second);
    client.toggleReaction(first, '👍');
    await restart(9);
    await tick();
    expect(server.bodies()).toEqual(['edited']);
    expect(server.stored[0].reactions).toEqual([{ emoji: '👍', user_ids: ['me'] }]);
    expect(device.size).toBe(0);
  });

  it('gives up, and says so, operations older than 10 minutes', async () => {
    server.add('old');
    await client.timeline().load();
    server.drop();
    client.editMessage(client.timeline().messages[0], 'new');
    await restart(11);
    expect(server.emits).toHaveLength(0);
    expect(shown()).toEqual(['old']);
    expect(toasts()).toEqual(['送信できませんでした']);
    expect(device.size).toBe(0);
  });
});

describe('"取り消す"', () => {
  const id = () => pending()[0].client_id;
  /** The copy of `clientId` that was on the way arrives now */
  const late = (clientId: string) => server.send({ clientId, body: 'a', attachmentIds: [], replyTo: null, silent: false, resend: true });

  it('takes away what was never written', async () => {
    server.drop();
    await send('a');
    await tick(60_000);
    client.discard(id());
    await tick();
    expect(pending()).toHaveLength(0);
    expect(device.size).toBe(0);
    await connect();
    expect(server.writes).toHaveLength(0);
  });

  it('has the server refuse a late copy of what it takes away', async () => {
    server.script = ['request-lost'];
    await send('a');
    const clientId = id();
    await tick(60_000);
    await connect();
    client.discard(clientId);
    await tick();
    expect(pending()).toHaveLength(0);
    expect(toasts()).toEqual([]);
    await late(clientId);
    expect(server.bodies()).toEqual([]);
  });

  it('says so when it had been sent', async () => {
    server.script = ['answer-lost'];
    await send('a');
    await tick(60_000);
    server.readable = false;
    await connect();
    server.readable = true;
    client.discard(id());
    await tick();
    expect(pending()).toHaveLength(0);
    expect(shown()).toEqual(['a']);
    expect(toasts()).toEqual(['送信されていました']);
    expect(server.bodies()).toEqual(['a']);
  });

  it('keeps the message when the server cannot be asked', async () => {
    server.script = ['request-lost'];
    await send('a');
    await tick(60_000);
    client.discard(id());
    await tick();
    expect(states()).toEqual([['a', 'failed']]);
    expect(toasts()).toEqual(['取り消せませんでした']);
  });

  it('cannot be sure with a server that does not recognize a client_id', async () => {
    server.dedupes = false;
    server.drop();
    await connect();
    server.script = ['held'];
    await send('a');
    await tick(60_000);
    client.discard(id());
    await tick();
    expect(states()).toEqual([['a', 'unknown']]);
  });
});

describe('"再送" after a "取り消す" that got no answer', () => {
  const id = () => pending()[0].client_id;

  /** 'a' never arrived, is shown as not sent, and the server takes the cancel without the app hearing of it */
  async function unanswered(): Promise<void> {
    server.script = ['request-lost'];
    await send('a');
    await tick(60_000);
    await connect();
    server.cancelScript = ['answer-lost'];
    client.discard(id());
    await tick();
    expect(states()).toEqual([['a', 'failed']]);
    expect(toasts()).toEqual(['取り消せませんでした']);
  }

  it('posts it once, under a new client_id', async () => {
    await unanswered();
    const old = id();
    client.retry(old);
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(server.writes.at(-1)!.clientId).not.toBe(old);
    expect(pending()).toHaveLength(0);
    expect(device.size).toBe(0);
  });

  it('does the same in a later run of the app', async () => {
    await unanswered();
    await restart();
    client.retry(id());
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
  });

  it('says so when it had been posted, and posts nothing more', async () => {
    server.script = ['answer-lost'];
    await send('a');
    await tick(60_000);
    server.readable = false;
    await connect();
    server.cancelScript = ['answer-lost'];
    client.discard(id());
    await tick();
    server.readable = true;
    client.retry(id());
    await tick();
    expect(server.bodies()).toEqual(['a']);
    expect(shown()).toEqual(['a']);
    expect(pending()).toHaveLength(0);
    expect(toasts()).toEqual(['取り消せませんでした', '送信されていました']);
  });

  it('keeps it, and says so, while the server still cannot be asked', async () => {
    await unanswered();
    server.drop();
    client.retry(id());
    await tick();
    expect(states()).toEqual([['a', 'failed']]);
    expect(toasts().at(-1)).toBe('送信できませんでした');
    await connect();
    client.retry(id());
    await tick();
    expect(server.bodies()).toEqual(['a']);
  });

  it('is not pressed while the answer to "取り消す" is awaited', async () => {
    server.script = ['request-lost'];
    await send('a');
    await tick(60_000);
    await connect();
    server.cancelScript = ['held'];
    client.discard(id());
    await tick();
    expect(pending()[0].cancelling).toBe(true);
    client.retry(id());
    await tick();
    server.held.shift()!();
    await tick();
    expect(pending()).toHaveLength(0);
    expect(server.writes).toHaveLength(1);
    expect(server.bodies()).toEqual([]);
  });

  it('can be closed when the server was rolled back since', async () => {
    await unanswered();
    server.drop();
    server.dedupes = false;
    await connect();
    client.retry(id());
    await tick();
    expect(states()).toEqual([['a', 'unknown']]);
  });
});

describe('another user on the same server', () => {
  const posted = () => server.stored.map((m) => [m.body, m.author_id]);

  async function connectAs(user: User): Promise<void> {
    server.drop();
    server.me = user;
    await connect();
  }

  it('writes nothing of the previous one, and takes it up when they are back', async () => {
    server.add('mine');
    await client.timeline().load();
    server.drop();
    client.editMessage(client.timeline().messages[0], 'edited');
    await send('a');
    await connectAs(CAROL);
    expect(pending()).toHaveLength(0);
    expect(server.writes).toHaveLength(0);
    expect(server.emits).toHaveLength(0);
    await send('b');
    await tick(120_000);
    expect(posted()).toEqual([['mine', 'me'], ['b', 'carol']]);
    expect(toasts()).toEqual([]);
    await connectAs(ME);
    await tick();
    expect(posted()).toEqual([['edited', 'me'], ['b', 'carol'], ['a', 'me']]);
    expect(pending()).toHaveLength(0);
    expect(device.size).toBe(0);
  });

  it('does not show a failed message of the previous one, which is there again for them', async () => {
    server.drop();
    await send('a');
    await tick(60_000);
    await connectAs(CAROL);
    expect(pending()).toHaveLength(0);
    await connectAs(ME);
    expect(states()).toEqual([['a', 'failed']]);
    expect(server.writes).toHaveLength(0);
  });

  it('gets nothing from a write of the previous one that ends after they connected', async () => {
    server.script = ['held'];
    await send('a');
    server.drop();
    await send('b');
    await connectAs(CAROL);
    server.held.shift()!();
    await tick(120_000);
    expect(posted()).toEqual([['a', 'me']]);
    await connectAs(ME);
    await tick();
    expect(posted()).toEqual([['a', 'me'], ['b', 'me']]);
    expect(pending()).toHaveLength(0);
    expect(device.size).toBe(0);
  });
});

describe('a message with an attachment', () => {
  const gone = '送信できませんでした: 添付ファイルが見つかりません。再度アップロードしてください';

  async function kept(): Promise<void> {
    server.drop();
    client.sendMessage({ body: '![[image.png]]', attachmentIds: ['f1'] });
    await restart(11);
    client.retry(pending()[0].client_id);
    await tick();
  }

  it('names it to the server, which posts it while the upload is there', async () => {
    server.files.add('f1');
    await kept();
    expect(server.writes.map((w) => w.attachmentIds)).toEqual([['f1']]);
    expect(server.bodies()).toEqual(['![[image.png]]']);
  });

  it('is not posted once the upload is gone, and says so', async () => {
    await kept();
    expect(server.bodies()).toEqual([]);
    expect(states()).toEqual([['![[image.png]]', 'failed']]);
    expect(toasts()).toEqual([gone]);
  });
});

describe('time that cannot be trusted', () => {
  it('does not send by itself after the clock went back', async () => {
    server.drop();
    await send('a');
    await restart(-60);
    expect(states()).toEqual([['a', 'failed']]);
    expect(server.writes).toHaveLength(0);
  });

  it('does not send by itself what waited through a sleep', async () => {
    server.drop();
    await send('a');
    // No timer runs while the device sleeps
    vi.setSystemTime(Date.now() + 3_600_000);
    await connect();
    expect(states()).toEqual([['a', 'failed']]);
    expect(server.writes).toHaveLength(0);
  });

  it('says nothing of old operations the server shows as done', async () => {
    server.add('old');
    server.add('delete me');
    await client.timeline().load();
    server.drop();
    const [first, second] = client.timeline().messages;
    client.editMessage(first, 'new');
    client.deleteMessage(second);
    client.toggleReaction(first, '👍');
    // Each had arrived: only the answers were lost
    server.stored = server.stored.filter((m) => m.id !== second.id);
    Object.assign(server.stored[0], { body: 'new', edited_at: 999, reactions: [{ emoji: '👍', user_ids: ['me'] }] });
    await restart(11);
    expect(server.emits).toHaveLength(0);
    expect(toasts()).toEqual([]);
    expect(shown()).toEqual(['new']);
    expect(device.size).toBe(0);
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

  it('do not take the error of a call or a session for their refusal', async () => {
    vi.spyOn(server, 'emit').mockImplementation(async () => {});
    client.deleteMessage(target());
    await tick();
    const push = (code: string) => (server as unknown as { push(e: ServerEvent): void }).push({ type: 'error', client_id: null, code, message: 'x' });
    push('not_found');
    push('forbidden');
    await tick();
    expect(shown()).toEqual(['old']);
    server.stored = [];
    push('not_found');
    await tick();
    expect(shown()).toEqual([]);
    await tick(120_000);
    expect(toasts()).not.toContain('送信できませんでした');
  });

  it('say nothing of a send that another device deleted, whichever is handled first', async () => {
    (server as unknown as { push(e: ServerEvent): void }).push({ type: 'error', client_id: 'c-gone', code: 'message_deleted', message: 'このメッセージは削除されています' });
    await tick();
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
