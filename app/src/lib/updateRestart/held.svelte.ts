// What an update brought back and the app has not put back yet. The plugin gives it only once, and it can go back only
// once the chat knows who is connected, and only for the server and user it was typed for: kept in localStorage until
// then. Also what is noted after a save, as Android goes on running until the install.
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import type { Message } from '../protocol/Message';
import type { ComposerKeep, EditKeep } from './handoff.svelte';
import type { KeptMessage } from './messages';

export type Owner = { server: string; user: string };
/** A value as it is saved: the next version of the app reads it */
export type Owned<T> = Owner & { value: T };
/** As `Owned`, with the number of the save (`noteSave`) */
export type OwnedSince<T> = Owned<T> & { save: number };

export type Held = Owner &
  (
    | { kind: 'messages'; value: KeptMessage[] }
    | { kind: 'composer'; value: ComposerKeep }
    | { kind: 'reply'; value: Message }
    | { kind: 'edit'; value: EditKeep }
  );

const HELD_KEY = 'disnans.update.held';
const CLOSED_KEY = 'disnans.update.closed';
const FILES_KEY = 'disnans.update.files';
/** How long the files of a save are left for a restore that has not come (the install may still follow) */
const FILES_FOR_MS = 24 * 60 * 60 * 1000;

function read<T>(key: string, empty: T): T {
  try {
    return (JSON.parse(getItem(key) ?? 'null') as T | null) ?? empty;
  } catch {
    return empty;
  }
}

function write(key: string, value: object | null): void {
  setItem(key, value === null || Object.keys(value).length === 0 ? null : JSON.stringify(value));
}

export class HeldStore {
  items = $state.raw<Held[]>(read<Held[]>(HELD_KEY, []));

  add(entry: Held): void {
    this.set([...this.items, entry]);
  }

  /** Drops `entry`, or keeps `rest` of it */
  replace(entry: Held, rest: Held | null): void {
    this.set(this.items.flatMap((x) => (x !== entry ? [x] : rest ? [rest] : [])));
  }

  /** The files the composer entries name */
  files(): string[] {
    return this.items.flatMap((x) => (x.kind === 'composer' ? (x.value.files ?? []).map((f) => f.id) : []));
  }

  private set(items: Held[]): void {
    this.items = items;
    write(HELD_KEY, items);
  }
}

/** Written for the next start only (a reload of the app): this run does not put them back */
export function holdForNextStart(entries: Held[]): void {
  write(HELD_KEY, [...read<Held[]>(HELD_KEY, []), ...entries]);
}

type Closable = 'reply' | 'edit';
// `saves` numbers the saves. Per message, the last save before its reply or edit was closed: the data of that save and
// of earlier ones is out of date for it. A later save can fail and leave such data, so nothing is dropped on saving
type Closed = { saves?: number } & Partial<Record<Closable, Record<string, number>>>;

export function noteSave(): number {
  const closed = read<Closed>(CLOSED_KEY, {});
  closed.saves = (closed.saves ?? 0) + 1;
  write(CLOSED_KEY, closed);
  return closed.saves;
}

/** The reply or edit of message `id` that was saved has since been sent, saved or cancelled */
export function noteClosed(kind: Closable, id: string): void {
  const closed = read<Closed>(CLOSED_KEY, {});
  closed[kind] = { ...closed[kind], [id]: closed.saves ?? 0 };
  write(CLOSED_KEY, closed);
}

/** Whether the one of message `id` that save number `save` kept was closed since (to be asked once, at the start) */
export function takeClosed(kind: Closable, id: string, save: number): boolean {
  const closed = read<Closed>(CLOSED_KEY, {});
  const since = (closed[kind]?.[id] ?? -1) >= save;
  delete closed[kind];
  write(CLOSED_KEY, closed);
  return since;
}

/** The files the last save wrote into its restore data (none once that was delivered) */
export function noteFiles(ids: readonly string[]): void {
  write(FILES_KEY, ids.length > 0 ? { at: Date.now(), ids } : null);
}

export function awaitedFiles(): string[] {
  const noted = read<{ at?: number; ids?: string[] }>(FILES_KEY, {});
  return noted.at !== undefined && Date.now() - noted.at < FILES_FOR_MS ? (noted.ids ?? []) : [];
}
