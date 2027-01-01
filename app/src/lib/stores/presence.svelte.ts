import { SvelteMap } from 'svelte/reactivity';
import { client } from './client.svelte';
import { uniqueViewers } from '../presence';

type Listener = (sessionId: string, viewers: readonly string[]) => void;

/**
 * セッションを開いている人（session.presence）の一覧。サーバーは、そのセッションを開いている接続にだけ送るので、
 * このデバイスが閉じた後と接続が切れた後の一覧は、古いまま残らないように、ここで消す
 */
class Presence {
  private byId = new SvelteMap<string, string[]>();
  /** このデバイスが開いているセッション */
  private opened = new Set<string>();
  private listeners = new Set<Listener>();
  private started = false;

  /** 自分を含む */
  viewers(sessionId: string): string[] {
    return this.byId.get(sessionId) ?? [];
  }

  /** このデバイスがセッションを開いた・閉じた（サーバーへは呼ぶ側が送る） */
  setOpen(sessionId: string, open: boolean): void {
    if (open) {
      this.opened.add(sessionId);
      return;
    }
    this.opened.delete(sessionId);
    this.set(sessionId, []);
  }

  /** サーバーから届いた一覧。開いていないセッションのものは、閉じる前に送られて閉じた後に届いた一覧なので、使わない */
  apply(sessionId: string, viewers: readonly string[]): void {
    if (this.opened.has(sessionId)) this.set(sessionId, uniqueViewers(viewers));
  }

  /** 一覧が変わるたびに呼ぶ */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    client.subscribe((ev) => {
      if (ev.type === 'session.presence') this.apply(ev.session_id, ev.user_ids);
    });
    // 接続し直すと、開いているものはもう一度開いたと通知され、一覧がまた届く
    client.subscribeLink((up) => {
      if (!up) for (const id of [...this.byId.keys()]) this.set(id, []);
    });
  }

  private set(sessionId: string, ids: string[]): void {
    if (ids.length > 0) this.byId.set(sessionId, ids);
    else if (!this.byId.delete(sessionId)) return;
    for (const fn of this.listeners) fn(sessionId, ids);
  }
}

export const presence = new Presence();
