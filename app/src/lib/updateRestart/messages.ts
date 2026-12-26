// Messages that are not known to be posted are kept on the device as they change (stores/unsent.ts), so an update
// carries none of its own. What is here reads what a released version (up to v0.2.98) put into an update: nothing of
// it is sent again by itself, and one that may have arrived comes back without "send again".
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import type { PendingMessage } from '../stores/timeline.svelte';

export type KeptMessage = Pick<PendingMessage, 'client_id' | 'author_id' | 'body' | 'reply_to' | 'reply_preview' | 'created_at' | 'silent' | 'unknown'>;

/** A send that is waiting for its outcome */
export function sending(p: PendingMessage): boolean {
  return p.busy && !p.failed && !p.unknown;
}

/** None: see the top */
export function keptMessages(_pending: readonly PendingMessage[]): KeptMessage[] {
  return [];
}

export function noteChanged(_ids: readonly string[], _pending: readonly PendingMessage[]): void {}

// What that version wrote down after its save: what became of the kept messages before the install
const CHANGED_KEY = 'disnans.update.messages';
type Changed = Record<string, 'gone' | 'unknown' | 'failed'>;

function changedSinceKept(): Changed {
  try {
    return JSON.parse(getItem(CHANGED_KEY) ?? '{}') as Changed;
  } catch {
    return {};
  }
}

/** What was kept, as it stands after the changes noted since (to be called once, at the start) */
export function sinceKept(kept: readonly KeptMessage[]): KeptMessage[] {
  const changed = changedSinceKept();
  setItem(CHANGED_KEY, null);
  return kept
    .filter((m) => changed[m.client_id] !== 'gone')
    .map((m) => (changed[m.client_id] === undefined ? m : { ...m, unknown: changed[m.client_id] === 'unknown' }));
}

/** The pending messages to add for what was kept (not those already there) */
export function restoredMessages(kept: readonly KeptMessage[], pending: readonly PendingMessage[]): PendingMessage[] {
  return kept
    .filter((m) => !pending.some((p) => p.client_id === m.client_id))
    .map((m) => ({
      ...m,
      id: m.client_id,
      attachments: [],
      reactions: [],
      edited_at: null,
      card: null,
      bot: null,
      attachment_ids: [],
      sent: m.unknown,
      failed: !m.unknown,
      busy: false,
    }));
}
