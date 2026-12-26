import { api } from '../api';
import { failureReason, isConnectionFailure } from '../connection';
import { commandErrorForLog, numbered } from '../logSafe';
import type { Message } from '../protocol/Message';
import type { Reaction } from '../protocol/Reaction';
import type { Block } from '../markdown';

/** 送信中（仮表示）のメッセージ */
export type PendingMessage = Message & {
  client_id: string;
  /** サーバーに書き込んだ（届いているかもしれない） */
  sent: boolean;
  /** Every server it was written to posts its client_id once, so it can be written again */
  dedup?: boolean;
  /** 投稿されなかったと分かっている失敗（再送できる） */
  failed: boolean;
  /** 送ったが結果が分からない（重複を判定しないサーバーだけ。再送せず、確認して消す）。failed と同時には立たない */
  unknown: boolean;
  /** The uploads the body embeds by name. The server posts the message only if each of them is still there */
  attachment_ids: string[];
  /** 「取り消す」 asked the server about this client_id, so it may refuse it from now on */
  cancel_asked?: boolean;
  /** The answer to that is awaited */
  cancelling?: boolean;
  /** 通知を送らない */
  silent: boolean;
  /** 送信の途中（二重に動かさない） */
  busy: boolean;
  /** When the user last asked for it to be sent (absent: `created_at`) */
  asked_at?: number;
  /** 本文の木（Rust が作ったものが届くまでは無い。無いときは本文をプレーンに描く） */
  markdown?: Block[];
};

const PAGE = 50;

/**
 * 最初の 1 ページを読むべきか。失敗したあとは読まない（自動で読み直すと、つながらないあいだ失敗を繰り返す）。
 * 読み直すのは、再試行の操作か、接続が戻って hello を受けたとき（client が呼ぶ）
 */
export function needsFirstLoad(ready: boolean, t: { loaded: boolean; loading: boolean; error: string | null }): boolean {
  return ready && !t.loaded && !t.loading && t.error === null;
}

/** メインチャットのメッセージ */
export class Timeline {
  messages = $state<Message[]>([]);
  pending = $state<PendingMessage[]>([]);
  loaded = $state(false);
  loading = $state(false);
  loadingOlder = $state(false);
  hasMore = $state(true);
  error = $state<string | null>(null);
  /** Called when `pending`, or whether one of them may be posted, changes */
  onPending: () => void = () => {};
  /** 失敗の原因が、つながらないこと（応答がない・届かない）か。画面は接続の案内を出す */
  errorIsConnection = $state(false);

  private latest: Promise<void> | null = null;

  /** 最新のページを取り、手元と突き合わせる（初回・再接続時）。読み込み中なら、その読み込みを返す */
  load(): Promise<void> {
    if (this.latest) return this.latest;
    if (this.loading) return Promise.resolve();
    this.latest = this.fetchLatest().finally(() => (this.latest = null));
    return this.latest;
  }

  private async fetchLatest(): Promise<void> {
    this.loading = true;
    this.error = null;
    this.errorIsConnection = false;
    try {
      const page = await api.messages({ limit: PAGE });
      this.settleDelivered(page);
      this.mergeLatest(page);
      if (!this.loaded) this.hasMore = page.length >= PAGE;
      this.loaded = true;
    } catch (e) {
      this.error = failureReason(e);
      this.errorIsConnection = isConnectionFailure(e);
      // 画面には出さず、診断の記録に残す
      console.warn(numbered(`[chat] history failed: ${commandErrorForLog(e)}`));
    } finally {
      this.loading = false;
    }
  }

  /**
   * 読み込み済みの範囲を、サーバーから読み直す（古い履歴まで）。添付の改名・削除は本文の表示（名前）を変えるが、
   * message.updated は出ないので、表示している分だけ読み直して反映する。範囲より古い履歴は、そのまま残す。
   */
  async reloadLoaded(): Promise<void> {
    if (this.loading || this.loadingOlder) return;
    const first = this.messages[0]?.id;
    if (!this.loaded || !first) return this.load();
    this.loading = true;
    try {
      let fetched: Message[] = [];
      let before: string | null = null;
      for (;;) {
        const page = await api.messages({ before, limit: PAGE });
        this.settleDelivered(page);
        fetched = [...page, ...fetched];
        // 読み込み済みの一番古いものまで届いたら、止める（ページは古い順に並ぶ）
        if (page.length < PAGE || page[0].id <= first) break;
        before = page[0].id;
      }
      this.messages = [...this.messages.filter((m) => m.id < first), ...fetched.filter((m) => m.id >= first)];
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loading = false;
    }
  }

  private mergeLatest(page: Message[]): void {
    if (page.length === 0) {
      this.messages = [];
      this.hasMore = false;
      return;
    }
    const oldest = page[0].id;
    const newestLocal = this.messages.at(-1)?.id;
    if (!newestLocal || newestLocal < oldest) {
      // 間が空いたので、最新ページで置き換える
      this.messages = page;
      this.hasMore = page.length >= PAGE;
      return;
    }
    // oldest より新しい範囲はサーバーの内容で置き換える（削除・編集を反映）
    const keep = this.messages.filter((m) => m.id < oldest);
    this.messages = [...keep, ...page];
  }

  async loadOlder(): Promise<void> {
    if (this.loadingOlder || !this.hasMore || !this.loaded) return;
    const before = this.messages[0]?.id;
    if (!before) return;
    this.loadingOlder = true;
    try {
      const page = await api.messages({ before, limit: PAGE });
      this.settleDelivered(page);
      const ids = new Set(this.messages.map((m) => m.id));
      this.messages = [...page.filter((m) => !ids.has(m.id)), ...this.messages];
      this.hasMore = page.length >= PAGE;
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    } finally {
      this.loadingOlder = false;
    }
  }

  find(id: string): Message | undefined {
    return this.messages.find((m) => m.id === id);
  }

  /** 作成・更新。ID 順に挿入する */
  upsert(msg: Message, clientId?: string | null): void {
    if (clientId) this.discardPending(clientId);
    const idx = this.messages.findIndex((m) => m.id === msg.id);
    if (idx !== -1) {
      // 構文木の無い同じ本文で置き換えるときは、今ある木を残す（確定の結果と echo のどちらが後に届いても、リンクや埋め込みが消えない）
      const old = this.messages[idx] as { body: string; markdown?: Block[] };
      const next = msg as { body: string; markdown?: Block[] };
      if (next.markdown === undefined && old.markdown !== undefined && old.body === next.body) next.markdown = old.markdown;
      this.messages[idx] = msg;
      return;
    }
    if (!this.loaded) return; // 読み込み時に取れる
    // 読み込んだ範囲より古いものは、さかのぼったときに取れる
    if (this.hasMore && this.messages.length > 0 && msg.id < this.messages[0].id) return;
    let i = this.messages.length;
    while (i > 0 && this.messages[i - 1].id > msg.id) i--;
    this.messages.splice(i, 0, msg);
  }

  remove(id: string): void {
    this.messages = this.messages.filter((m) => m.id !== id);
  }

  patch(id: string, fn: (m: Message) => void): void {
    const m = this.messages.find((x) => x.id === id);
    if (m) fn(m);
  }

  /** `id` への返信の、返信先の要約を差し替える（返信先が編集・削除されたとき。削除なら null） */
  setReplyPreview(id: string, preview: Message['reply_preview']): void {
    for (const m of this.messages) if (m.reply_to === id) m.reply_preview = preview;
  }

  setReactions(id: string, reactions: Reaction[]): void {
    this.patch(id, (m) => {
      m.reactions = reactions;
    });
  }

  addPending(p: PendingMessage): void {
    this.pending.push(p);
    this.onPending();
  }

  /** Puts back what an earlier run had not confirmed: sent before anything added since, so ahead of it */
  restorePending(list: PendingMessage[]): void {
    this.pending.unshift(...list.filter((m) => !this.pending.some((p) => p.client_id === m.client_id)));
    this.onPending();
  }

  /**
   * 同じ client_id の error を反映する。投稿されないと保証されるコードなら failed（再送可）、
   * それ以外は unknown（再送しない）。unknown のあとで保証されるコードが来たら failed にする。
   * 戻り値は反映後の状態（仮表示がなければ null）
   */
  settleFromError(clientId: string, rejected: boolean): 'failed' | 'unknown' | null {
    const p = this.pending.find((x) => x.client_id === clientId);
    if (!p) return null;
    if (rejected) {
      p.failed = true;
      p.unknown = false;
      p.sent = false; // not posted, so writing it again cannot post it twice
    } else if (!p.failed) {
      p.unknown = true;
    }
    this.onPending();
    return p.failed ? 'failed' : 'unknown';
  }

  /** 同じ client_id の仮表示の状態（仮表示がなければ null） */
  sendState(clientId: string): 'sending' | 'failed' | 'unknown' | null {
    const p = this.pending.find((x) => x.client_id === clientId);
    if (!p) return null;
    return p.failed ? 'failed' : p.unknown ? 'unknown' : 'sending';
  }

  /**
   * 送信済みで確定していないものを unknown にする（再送しない）。重複を判定するサーバーにだけ送ったものは、再送できるので変えない
   */
  markSentUnknown(): void {
    for (const p of this.pending) if (p.sent && !p.failed && !p.dedup) p.unknown = true;
    this.onPending();
  }

  /** The history names the client_id of the user's own messages: a pending one that is in it was posted */
  private settleDelivered(page: Message[]): void {
    if (this.pending.length === 0) return;
    const posted = new Set(page.map((m) => (m as Message & { sent_client_id?: string }).sent_client_id));
    if (!this.pending.some((p) => posted.has(p.client_id))) return;
    this.pending = this.pending.filter((p) => !posted.has(p.client_id));
    this.onPending();
  }

  /** Takes out the pending ones of other users than `userId` */
  keepPendingOf(userId: string): void {
    if (this.pending.every((p) => p.author_id === userId)) return;
    this.pending = this.pending.filter((p) => p.author_id === userId);
    this.onPending();
  }

  /** 取り消す（仮表示を外す） */
  discardPending(clientId: string): void {
    if (!this.pending.some((p) => p.client_id === clientId)) return;
    this.pending = this.pending.filter((p) => p.client_id !== clientId);
    this.onPending();
  }
}
