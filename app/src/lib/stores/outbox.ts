// What was sent or done in the chat and is not confirmed yet. It is written again after a reconnect: a message under
// the same client_id (the server posts it once), an edit, a delete and a reaction as they are (applying one twice
// changes nothing). Without a confirmation in SEND_DEADLINE_MS it is given up. All of it is kept on the device
// (unsent.ts), and a later run takes it up again.
import { api } from '../api';
import { errorText } from '../errors';
import type { Message } from '../protocol/Message';
import type { Reaction } from '../protocol/Reaction';
import type { ServerEvent } from '../protocol/ServerEvent';
import { SEND_TEXT, describeEmitError, emitFailureText, isRejectedSendCode } from '../sendOutcome';
import type { ChatTransport, SendOutcome } from '../transport/chat';
import type { PendingMessage, Timeline } from './timeline.svelte';
import { unsentStore, type OpEvent, type Unsent, type UnsentMessage, type UnsentOp, type UnsentStore } from './unsent';

/** How long a send or an operation may go unconfirmed: longer than the wait for an answer and a reconnect */
export const SEND_DEADLINE_MS = 60_000;
/** The wait before writing again on a connection that stays up */
export const RETRY_DELAY_MS = 5_000;
/** A later run sends by itself only what the user asked for this recently */
export const AUTO_RESEND_MS = 10 * 60_000;

const PAGE = 50;

type Op = UnsentOp & { timer: ReturnType<typeof setTimeout> };

/**
 * The codes the server answers an edit, a delete or a reaction with. They name no operation, and calls and sessions
 * answer with some of them too
 */
const OP_ERRORS: ReadonlySet<string> = new Set([
  'not_found',
  'forbidden',
  'empty_message',
  'body_too_long',
  'invalid_link',
  'invalid_emoji',
  'bot_not_editable',
  'card_not_editable',
]);

export type OutboxDeps = {
  timeline: Timeline;
  chat: () => ChatTransport | null;
  connected: () => boolean;
  reconnect: () => void;
  userId: () => string | null;
  toast: (text: string) => void;
  /** Shows `body` as the body of the message `id` */
  show: (id: string, body: string, editedAt: number | null) => void;
  /** A message of an earlier run was added to the pending ones */
  restored?: (p: PendingMessage) => void;
  store?: UnsentStore;
};

/** A message that is still to be written */
function waiting(p: PendingMessage): boolean {
  return !p.failed && !p.unknown && !p.busy;
}

function opKey(event: OpEvent): string {
  switch (event.type) {
    case 'message.edit':
      return `e:${event.message_id}`;
    case 'message.delete':
      return `d:${event.message_id}`;
    default:
      return `r:${event.message_id}:${event.emoji}`;
  }
}

function keptMessage(p: PendingMessage): UnsentMessage {
  const { client_id, author_id, body, reply_to, reply_preview, created_at, silent, attachment_ids, sent, failed, unknown } = p;
  return {
    client_id, author_id, body, reply_to, reply_preview, created_at, silent, attachment_ids, sent, failed, unknown,
    dedup: !!p.dedup,
    asked_at: p.asked_at ?? created_at,
  };
}

/** What was kept, as a pending message of this run. One asked for long ago is not sent by itself */
function revived(m: UnsentMessage, now: number): PendingMessage {
  const stale = !m.failed && !m.unknown && now - m.asked_at > AUTO_RESEND_MS;
  // Written to a server that may post it twice: it cannot be sent again either
  const unknown = m.unknown || (stale && m.sent && !m.dedup);
  return {
    ...m,
    id: m.client_id,
    attachments: [],
    reactions: [],
    edited_at: null,
    card: null,
    bot: null,
    unknown,
    failed: m.failed || (stale && !unknown),
    busy: false,
  };
}

function reacted(reactions: Reaction[], emoji: string, userId: string | null): boolean {
  return !!userId && !!reactions.find((r) => r.emoji === emoji)?.user_ids.includes(userId);
}

/** The server's messages back to `oldest`; null when they cannot be read */
async function serverMessages(oldest: string): Promise<Map<string, Message> | null> {
  const found = new Map<string, Message>();
  let before: string | null = null;
  try {
    for (;;) {
      const page = await api.messages({ before, limit: PAGE });
      for (const m of page) found.set(m.id, m);
      if (page.length < PAGE || page[0].id <= oldest) return found;
      before = page[0].id;
    }
  } catch {
    return null;
  }
}

export class Outbox {
  /** The server of this connection posts a client_id once (from `hello`) */
  private dedupesNow = false;
  /** Whose is kept on the device; null until what an earlier run left has been read */
  private owner: string | null = null;
  private restoring: { owner: string; done: Promise<void> } | null = null;
  private cancelling = new Set<string>();
  private store: UnsentStore;
  private deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  private retry: ReturnType<typeof setTimeout> | null = null;
  private pumping = false;
  private replaying = false;
  private ops = new Map<string, Op>();
  /** The keys of the operation writes whose answer has not come, in the order written */
  private written: string[] = [];

  constructor(private deps: OutboxDeps) {
    this.store = deps.store ?? unsentStore;
    deps.timeline.onPending = () => this.save();
  }

  /** The server of this connection stores a message, and an upload, once however often it arrives */
  get dedupes(): boolean {
    return this.dedupesNow;
  }

  // ---- messages ----

  /** Sends a pending message that was just added, or asked to be sent again */
  post(clientId: string): void {
    this.arm(clientId);
    const asked = this.find(clientId);
    if (asked) asked.asked_at = Date.now();
    this.save();
    if (!this.deps.connected()) {
      this.deps.reconnect();
      return;
    }
    const { pending } = this.deps.timeline;
    const at = pending.findIndex((p) => p.client_id === clientId);
    if (at < 0) return;
    if (this.unsafe(pending[at])) this.doubt(pending[at]);
    // Behind one still to be written it waits its turn, so that they are posted in the order sent
    else if (pending.slice(0, at).some(waiting)) void this.pump();
    else void this.deliver(pending[at]);
  }

  /** A connection is up (`hello`). `owner` names its server and user, whose is kept on the device */
  async connected(dedupes: boolean, owner?: string): Promise<void> {
    this.dedupesNow = dedupes;
    if (owner !== undefined) {
      if (this.restoring?.owner !== owner) this.restoring = { owner, done: this.restore(owner) };
      await this.restoring.done;
    }
    await this.lost();
  }

  /** Takes up what an earlier run of the app had not confirmed */
  private async restore(owner: string): Promise<void> {
    let saved: Unsent;
    try {
      saved = await this.store.load(owner);
    } catch (e) {
      // Read again at the next connection; until then what is stored is left as it is
      console.warn('[chat] cannot read what was not sent', e);
      this.restoring = null;
      return;
    }
    const now = Date.now();
    let expired = false;
    for (const op of saved.ops) {
      if (now - op.asked_at > AUTO_RESEND_MS) expired = true;
      else if (!this.ops.has(opKey(op.event))) this.add(opKey(op.event), op);
    }
    // Too old to do by itself, and there is no button for it: only told
    if (expired) this.deps.toast(SEND_TEXT.failed);
    // From here on what is pending replaces what was kept
    this.owner = owner;
    const messages = saved.messages.map((m) => revived(m, now));
    this.deps.timeline.restorePending(messages);
    for (const p of messages) this.deps.restored?.(p);
  }

  private save(): void {
    if (this.owner === null) return;
    this.store.save(this.owner, {
      messages: this.deps.timeline.pending.map(keptMessage),
      ops: [...this.ops.values()].map(({ event, original, earlier, asked_at }) => ({ event, original, earlier, asked_at })),
    });
  }

  /** Answers and events may have been lost: a new connection, or one that skipped some */
  async lost(): Promise<void> {
    this.written = [];
    await this.resume();
  }

  /**
   * 「取り消す」: the message is as if it never was only when it is known not to have reached the server, and never
   * will. Otherwise it is shown as what it is
   */
  async discard(clientId: string): Promise<void> {
    const p = this.find(clientId);
    if (!p || this.cancelling.has(clientId)) return;
    if (!p.sent) {
      this.drop(clientId);
      return;
    }
    // Written to a server that may have posted it without remembering it: nothing can tell
    if (!p.dedup) {
      this.doubt(p);
      return;
    }
    this.cancelling.add(clientId);
    try {
      // The server says whether it was posted, and if not, never posts it
      const { posted } = await api.cancelSend(clientId);
      this.drop(clientId);
      if (posted) {
        this.deps.toast(SEND_TEXT.wasSent);
        void this.deps.timeline.reloadLoaded();
      }
    } catch (e) {
      console.warn(`[chat] cannot take a send back: ${describeEmitError(e)}`);
      this.deps.toast(SEND_TEXT.discardFailed);
    } finally {
      this.cancelling.delete(clientId);
    }
  }

  /** Takes up what waits */
  async resume(): Promise<void> {
    const { timeline } = this.deps;
    for (const p of timeline.pending) {
      if (!p.failed && !p.unknown && !this.deadlines.has(p.client_id)) this.arm(p.client_id);
    }
    if (!this.deps.connected()) return;
    // One that is being written gets its answer by itself
    for (const p of timeline.pending) if (!p.failed && !p.busy && this.unsafe(p)) this.doubt(p);
    // What arrived before the connection was lost is in the history, and is not written again
    if (timeline.pending.length > 0) await timeline.load();
    await this.flush();
  }

  /** An `error` event that names a send. False when no pending message has this client_id */
  sendFailed(clientId: string, code: string, message: string): boolean {
    if (!this.find(clientId)) return false;
    if (code === 'message_deleted') this.drop(clientId);
    else if (isRejectedSendCode(code)) this.reject(clientId, errorText(code, message));
    else this.unanswered(clientId);
    return true;
  }

  private find(clientId: string): PendingMessage | undefined {
    return this.deps.timeline.pending.find((p) => p.client_id === clientId);
  }

  /** Written before, to where writing it again could post it twice */
  private unsafe(p: PendingMessage): boolean {
    return p.sent && !(p.dedup && this.dedupesNow);
  }

  private doubt(p: PendingMessage): void {
    this.disarm(p.client_id);
    p.failed = false;
    p.unknown = true;
    this.save();
  }

  private arm(clientId: string): void {
    this.disarm(clientId);
    this.deadlines.set(
      clientId,
      setTimeout(() => this.expire(clientId), SEND_DEADLINE_MS),
    );
  }

  private disarm(clientId: string): void {
    clearTimeout(this.deadlines.get(clientId));
    this.deadlines.delete(clientId);
  }

  private expire(clientId: string): void {
    this.deadlines.delete(clientId);
    const p = this.find(clientId);
    if (p && !p.unknown) p.failed = true;
    this.save();
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.deps.connected()) {
        const next = this.deps.timeline.pending.find(waiting);
        if (!next) break;
        if (this.unsafe(next)) {
          this.doubt(next);
          continue;
        }
        const clientId = next.client_id;
        if (!(await this.deliver(next))) break;
        // Still waiting: the ones after it wait too, so that the order stays
        const left = this.find(clientId);
        if (left && !left.failed && !left.unknown) break;
      }
    } finally {
      this.pumping = false;
    }
  }

  private async deliver(p: PendingMessage): Promise<SendOutcome | null> {
    const chat = this.deps.chat();
    if (!chat || p.busy) return null;
    const clientId = p.client_id;
    const before = { sent: p.sent, dedup: p.dedup };
    p.busy = true;
    p.dedup = this.dedupesNow && (!before.sent || !!before.dedup);
    p.sent = true;
    // Before it is written: a run that ends now must know that it may arrive
    this.save();
    try {
      const outcome = await chat.send({
        clientId,
        body: p.body,
        attachmentIds: p.attachment_ids,
        replyTo: p.reply_to,
        silent: p.silent,
        resend: before.sent,
      });
      if (outcome.outcome === 'notSent') {
        Object.assign(p, before);
        this.save();
      }
      this.settle(clientId, outcome);
      return outcome;
    } finally {
      p.busy = false;
    }
  }

  private settle(clientId: string, outcome: SendOutcome): void {
    switch (outcome.outcome) {
      case 'confirmed':
        // The same as the echo (message.created): either may come first
        this.disarm(clientId);
        this.deps.timeline.upsert(outcome.message, outcome.clientId);
        return;
      case 'rejected':
        this.reject(clientId, errorText(outcome.code, outcome.message));
        return;
      case 'notSent':
        if (outcome.offline) this.unanswered(clientId);
        else this.reject(clientId, outcome.reason);
        return;
      case 'unknown':
        // It was posted, and deleted since: nothing is left to send
        if (outcome.reason.kind === 'serverError' && outcome.reason.code === 'message_deleted') this.drop(clientId);
        else this.unanswered(clientId);
        return;
    }
  }

  /** No answer: written again later where that cannot post it twice, and otherwise shown as unknown */
  private unanswered(clientId: string): void {
    const p = this.find(clientId);
    if (!p) return;
    if (this.unsafe(p)) this.doubt(p);
    else if (!p.failed) this.later();
  }

  /** It was not posted, and sending it again as it is would not help by itself */
  private reject(clientId: string, reason: string): void {
    const { timeline } = this.deps;
    const before = timeline.sendState(clientId);
    if (!timeline.settleFromError(clientId, true)) return;
    this.disarm(clientId);
    if (before !== 'failed') this.deps.toast(reason ? `${SEND_TEXT.failed}: ${reason}` : SEND_TEXT.failed);
  }

  private drop(clientId: string): void {
    this.disarm(clientId);
    this.deps.timeline.discardPending(clientId);
  }

  private later(): void {
    if (!this.deps.connected()) {
      this.deps.reconnect();
      return;
    }
    this.retry ??= setTimeout(() => {
      this.retry = null;
      void this.flush();
    }, RETRY_DELAY_MS);
  }

  private async flush(): Promise<void> {
    await Promise.all([this.pump(), this.replay()]);
  }

  // ---- edits, deletes and reactions ----

  /** To be called before the new body is shown: `msg` still has the old one */
  edit(msg: Message, body: string): void {
    const key = `e:${msg.id}`;
    const old = this.ops.get(key);
    const original = old?.original ?? { body: msg.body, edited_at: msg.edited_at };
    const earlier = old?.event.type === 'message.edit' ? [...old.earlier, old.event.body] : [];
    this.put(key, { type: 'message.edit', message_id: msg.id, body }, original, earlier);
  }

  delete(messageId: string): void {
    for (const [key, op] of [...this.ops]) if (op.event.message_id === messageId) this.forget(key);
    this.put(`d:${messageId}`, { type: 'message.delete', message_id: messageId });
  }

  react(messageId: string, emoji: string, on: boolean): void {
    this.put(`r:${messageId}:${emoji}`, { type: on ? 'reaction.add' : 'reaction.remove', message_id: messageId, emoji });
  }

  /** What an unconfirmed reaction asks for; undefined when there is none */
  wanted(messageId: string, emoji: string): boolean | undefined {
    const op = this.ops.get(`r:${messageId}:${emoji}`);
    return op && op.event.type === 'reaction.add';
  }

  /** An event that may confirm an operation */
  observe(ev: ServerEvent): void {
    switch (ev.type) {
      case 'message.updated': {
        const key = `e:${ev.message.id}`;
        this.answered((k) => k === key);
        const op = this.ops.get(key);
        if (op?.event.type !== 'message.edit' || this.written.includes(key)) return;
        if (ev.message.edited_at !== op.original?.edited_at || ev.message.body === op.event.body) this.forget(key);
        return;
      }
      case 'message.deleted': {
        for (const [key, op] of this.ops) {
          if (op.event.message_id !== ev.message_id) continue;
          this.forget(key);
          this.written = this.written.filter((k) => k !== key);
        }
        return;
      }
      case 'reaction.updated': {
        this.answered((k) => k.startsWith(`r:${ev.message_id}:`));
        for (const [key, { event }] of this.ops) {
          if (event.type !== 'reaction.add' && event.type !== 'reaction.remove') continue;
          if (event.message_id !== ev.message_id || this.written.includes(key)) continue;
          if (reacted(ev.reactions, event.emoji, this.deps.userId()) === (event.type === 'reaction.add')) this.forget(key);
        }
        return;
      }
    }
  }

  /**
   * An `error` event without a client_id. True when there is nothing to tell: what was to be deleted is gone already
   */
  refused(code: string): boolean {
    if (!OP_ERRORS.has(code)) return false;
    // These two also answer calls and sessions, so the error may be no operation's: what the server has decides
    if (code === 'not_found' || code === 'forbidden') {
      const deleting = this.written.some((key) => key.startsWith('d:'));
      void this.check();
      return code === 'not_found' && deleting;
    }
    // The rest are the answer to an edit or a reaction only, in the order written
    const kind = code === 'invalid_emoji' ? 'r:' : 'e:';
    const at = this.written.findIndex((key) => key.startsWith(kind));
    if (at < 0) return false;
    const [key] = this.written.splice(at, 1);
    const op = this.ops.get(key);
    if (!op || this.written.includes(key)) return false;
    this.forget(key);
    this.revert(op);
    return false;
  }

  private put(key: string, event: OpEvent, original: Op['original'] = null, earlier: string[] = []): void {
    const op = this.add(key, { event, original, earlier, asked_at: Date.now() });
    this.save();
    if (this.deps.connected()) void this.write(key, op);
    else this.deps.reconnect();
  }

  private add(key: string, kept: UnsentOp): Op {
    clearTimeout(this.ops.get(key)?.timer);
    const op: Op = { ...kept, timer: setTimeout(() => this.giveUp(key), SEND_DEADLINE_MS) };
    this.ops.set(key, op);
    return op;
  }

  private forget(key: string): void {
    clearTimeout(this.ops.get(key)?.timer);
    if (this.ops.delete(key)) this.save();
  }

  private answered(match: (key: string) => boolean): void {
    const at = this.written.findIndex(match);
    if (at >= 0) this.written.splice(at, 1);
  }

  private revert(op: Op): void {
    if (op.original) this.deps.show(op.event.message_id, op.original.body, op.original.edited_at);
  }

  private giveUp(key: string): void {
    const op = this.ops.get(key);
    if (!op) return;
    this.forget(key);
    this.written = this.written.filter((k) => k !== key);
    this.revert(op);
    this.deps.toast(SEND_TEXT.failed);
    if (this.deps.connected()) void this.deps.timeline.reloadLoaded();
  }

  private async write(key: string, op: Op): Promise<void> {
    const chat = this.deps.chat();
    if (!chat) return;
    this.written.push(key);
    try {
      await chat.emit(op.event);
    } catch (e) {
      this.answered((k) => k === key);
      console.warn(`[chat] chat_emit failed: type=${op.event.type} ${describeEmitError(e)}`);
      const code = (e as { code?: unknown } | null)?.code;
      // These two do not go however often they are tried
      if (code !== 'send_not_allowed' && code !== 'invalid_request') {
        this.later();
        return;
      }
      if (this.ops.get(key) === op) {
        this.forget(key);
        this.revert(op);
      }
      const text = emitFailureText(e);
      if (text) this.deps.toast(text);
    }
  }

  /** After a reconnect: writes what is still wanted, judged by what the server has now */
  private async replay(): Promise<void> {
    if (this.replaying) return;
    // Those written on this connection wait for their answers
    const unwritten = () => [...this.ops].filter(([key]) => !this.written.includes(key));
    const ids = unwritten().map(([, op]) => op.event.message_id).sort();
    if (ids.length === 0 || !this.deps.connected()) return;
    this.replaying = true;
    try {
      const server = await serverMessages(ids[0]);
      if (!server) {
        this.later();
        return;
      }
      for (const [key, op] of unwritten()) {
        if (this.ops.get(key) !== op || this.judge(key, op, server, ids[0])) continue;
        const m = server.get(op.event.message_id);
        if (!m) continue;
        if (op.event.type === 'message.edit') this.deps.show(m.id, op.event.body, m.edited_at ?? Date.now());
        await this.write(key, op);
      }
    } finally {
      this.replaying = false;
    }
  }

  /** Forgets the operations that the server shows as done or moot. Writes nothing */
  private async check(): Promise<void> {
    const ops = [...this.ops];
    if (ops.length === 0) return;
    const [oldest] = ops.map(([, op]) => op.event.message_id).sort();
    const server = await serverMessages(oldest);
    if (!server) return;
    for (const [key, op] of ops) {
      if (this.ops.get(key) === op && this.judge(key, op, server, oldest)) this.written = this.written.filter((k) => k !== key);
    }
  }

  /** True when `op` is no longer wanted, and then forgotten. `server` has the messages back to `oldest` */
  private judge(key: string, op: Op, server: Map<string, Message>, oldest: string): boolean {
    const m = server.get(op.event.message_id);
    if (!m) {
      // Older than what was read, it cannot be judged; otherwise it is deleted
      if (op.event.message_id < oldest) return false;
      this.forget(key);
      this.deps.timeline.remove(op.event.message_id);
      return true;
    }
    if (!this.settled(op, m)) return false;
    this.forget(key);
    this.deps.timeline.upsert(m);
    return true;
  }

  /** Whether writing `op` is no longer wanted, the server having `m` */
  private settled(op: Op, m: Message): boolean {
    switch (op.event.type) {
      case 'message.delete':
        return false;
      case 'message.edit':
        // Also when it was edited since, by another device: that is the newer one
        return m.body === op.event.body || (m.edited_at !== op.original?.edited_at && !op.earlier.includes(m.body));
      default:
        return reacted(m.reactions, op.event.emoji, this.deps.userId()) === (op.event.type === 'reaction.add');
    }
  }
}
