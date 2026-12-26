// Messages that are not known to be posted, carried across an update. Nothing is sent again by itself, and the server
// does not recognize a message it already got: one that may have arrived comes back without "send again".
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import type { PendingMessage } from '../stores/timeline.svelte';

export type KeptMessage = Pick<PendingMessage, 'client_id' | 'author_id' | 'body' | 'reply_to' | 'reply_preview' | 'created_at' | 'silent' | 'unknown'>;

/** A send that is waiting for its outcome */
export function sending(p: PendingMessage): boolean {
  return p.busy && !p.failed && !p.unknown;
}

function mayHaveArrived(p: PendingMessage): boolean {
  return p.unknown || (p.sent && !p.failed);
}

export function keptMessages(pending: readonly PendingMessage[]): KeptMessage[] {
  return pending.map((p) => ({
    client_id: p.client_id,
    author_id: p.author_id,
    body: p.body,
    reply_to: p.reply_to,
    reply_preview: p.reply_preview,
    created_at: p.created_at,
    silent: p.silent,
    unknown: mayHaveArrived(p),
  }));
}

// Android goes on running after the save, and the install may not follow: what became of the kept messages since then
// is written here, so that a later start does not bring back one that was posted or discarded meanwhile.
const CHANGED_KEY = 'disnans.update.messages';
type Changed = Record<string, 'gone' | 'unknown' | 'failed'>;

/** To be called with the messages now pending, for those that any save kept (`ids`) */
export function noteChanged(ids: readonly string[], pending: readonly PendingMessage[]): void {
  const changed: Changed = {};
  for (const id of ids) {
    const p = pending.find((x) => x.client_id === id);
    if (!p) changed[id] = 'gone';
    else if (sending(p) || mayHaveArrived(p)) changed[id] = 'unknown';
    else if (p.failed) changed[id] = 'failed';
  }
  setItem(CHANGED_KEY, Object.keys(changed).length > 0 ? JSON.stringify(changed) : null);
}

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
