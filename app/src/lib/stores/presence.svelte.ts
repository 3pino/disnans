import { SvelteMap } from 'svelte/reactivity';
import { client } from './client.svelte';
import { uniqueViewers } from '../presence';

/** セッションを開いている人（session.presence）の一覧 */
class Presence {
  private byId = new SvelteMap<string, string[]>();
  private started = false;

  /** 自分を含む */
  viewers(sessionId: string): string[] {
    return this.byId.get(sessionId) ?? [];
  }

  apply(sessionId: string, viewers: readonly string[]): void {
    const ids = uniqueViewers(viewers);
    if (ids.length === 0) this.byId.delete(sessionId);
    else this.byId.set(sessionId, ids);
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    client.subscribe((ev) => {
      if (ev.type === 'session.presence') this.apply(ev.session_id, ev.user_ids);
    });
  }
}

export const presence = new Presence();
