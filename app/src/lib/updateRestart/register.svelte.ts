// What an update takes across the restart (tauri-plugin-update-restart, through app-kit-web's updateRestart): the
// screen, what was typed and not posted, and the work in progress. Registered once, as the app starts.
//
// The names and the shapes of the saved values are read by the next version of the app: only change them so that it
// still reads what an older one wrote.
import { untrack } from 'svelte';
import { updateRestart, type UpdateRestart } from '@3pino/app-kit-web/core/updateRestart';
import { call } from '../call/instance.svelte';
import { getServerUrl } from '../config';
import { AppError } from '../errors';
import { errorForLog } from '../logSafe';
import { markdownTreeOf } from '../transport/markdownTree';
import type { NavState, Panel } from '../navHistory';
import { HOME, sameNav } from '../navHistory';
import { pluginHost } from '../plugins/host.svelte';
import type { Message } from '../protocol/Message';
import { client } from '../stores/client.svelte';
import { reply } from '../stores/reply.svelte';
import { ui } from '../stores/ui.svelte';
import { composerHandoff, editHandoff, type ComposerKeep, type EditKeep, type StashedFile } from './handoff.svelte';
import { awaitedFiles, holdForNextStart, HeldStore, noteClosed, noteFiles, noteSave, takeClosed, type Held, type Owned, type OwnedSince, type Owner } from './held.svelte';
import { keptMessages, noteChanged, restoredMessages, sending, sinceKept, type KeptMessage } from './messages';
import { fileStash, type FileStash } from './stash';
import { pluginUploads } from './uploads.svelte';
import { waitUntil } from './wait';

/** How long sends in progress get to finish before the messages are saved (a save has 3 seconds) */
const SEND_WAIT_MS = 2500;
/** How long a restored plugin view waits for its plugin to load */
const PLUGIN_WAIT_MS = 30_000;

type ScreenKeep = { nav: NavState; stack: NavState[] };

/** A timeline panel is made by a running plugin, and search results are not kept: neither comes back */
function restorable(s: NavState): NavState {
  return { ...s, searchOpen: false, panel: s.panel?.kind === 'timeline' ? null : s.panel };
}

/** Opens the plugin view once its plugin has loaded, unless the user has gone elsewhere meanwhile */
function reopenPluginView(panel: Extract<Panel, { kind: 'plugin' }>): void {
  const shown = ui.navState();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = $effect.root(() => {
    $effect(() => {
      if (!pluginHost.runtime(panel.plugin)?.views.has(panel.view)) return;
      untrack(() => {
        if (sameNav(ui.navState(), shown)) ui.restoreNav({ ...ui.navState(), panel }, ui.navStack);
      });
      queueMicrotask(done);
    });
  });
  const done = () => {
    clearTimeout(timer);
    stop();
  };
  timer = setTimeout(done, PLUGIN_WAIT_MS);
}

function saveScreen(): ScreenKeep | null {
  const nav = restorable(ui.navState());
  const stack = ui.navStack.map(restorable);
  return stack.length === 0 && sameNav(nav, HOME) ? null : { nav, stack };
}

function restoreScreen({ nav, stack }: ScreenKeep): void {
  if (nav.panel?.kind !== 'plugin') {
    ui.restoreNav(nav, stack);
    return;
  }
  ui.restoreNav({ ...nav, panel: null }, stack);
  reopenPluginView(nav.panel);
}

/** Who is connected; null until the chat has said */
function owner(): Owner | null {
  return client.me ? { server: getServerUrl(), user: client.me.id } : null;
}

function owned<T>(value: T | null): Owned<T> | null {
  const who = owner();
  return who && value !== null ? { ...who, value } : null;
}

/** A reply or an edit, with the save it was kept by (see `noteClosed`) */
function ownedSince<T>(value: T | null): OwnedSince<T> | null {
  const save = noteSave();
  const kept = owned(value);
  return kept && { ...kept, save };
}

/**
 * Before the app loads itself again (the server's address changed): what only the page holds (the files not attached
 * yet, the reply, the edit) is held as an update holds it, and comes back for the same user. Unsent messages and the
 * draft are on the device already. Rejects when a file is not written; the returned function is to be called right
 * before the reload
 */
export async function holdForReload(): Promise<() => void> {
  const who = owner();
  if (!who) return () => {};
  const composer = await composerHandoff.source?.snapshot().catch((e: unknown) => {
    console.warn('could not put the files aside', errorForLog(e));
    throw new AppError('添付の未保存');
  });
  const entries: Held[] = [];
  if (composer?.files?.length) entries.push({ ...who, kind: 'composer', value: { files: composer.files } });
  const message = reply.get();
  if (message) entries.push({ ...who, kind: 'reply', value: message });
  const id = ui.editing;
  const body = id ? editHandoff.body(id) : null;
  if (id && body !== null && body !== client.findMessage(id)?.body) entries.push({ ...who, kind: 'edit', value: { id, body } });
  return () => holdForNextStart(entries);
}

function addMessages(messages: KeptMessage[]): void {
  const timeline = client.timeline();
  for (const message of restoredMessages(messages, timeline.pending)) {
    timeline.addPending(message);
    void markdownTreeOf(message.body).then((tree) => {
      const p = timeline.pending.find((x) => x.client_id === message.client_id);
      if (tree && p) p.markdown = tree;
    });
  }
}

/** Registers everything with `registry`. The returned function takes it all away (for tests) */
export function startUpdateRestart(registry: UpdateRestart = updateRestart, stash: FileStash = fileStash): () => void {
  /** What was restored and waits for its server and user (see held.svelte.ts) */
  const held = new HeldStore();
  /** The messages that were saved, by any save of this run, followed until the app quits (see messages.ts) */
  let kept = $state.raw<string[]>([]);
  /** The reply target and the edit that were saved last, followed until one is closed */
  let keptReply = $state.raw<string | null>(null);
  let keptEdit = $state.raw<string | null>(null);
  /** The held draft and files being handed to the composer */
  let giving: Held | null = null;
  /** Held entries of which some file could not be read in this run */
  const unread = new WeakSet<Held>();

  async function saveMessages(): Promise<Owned<KeptMessage[]> | null> {
    const pending = () => client.timeline().pending;
    await waitUntil(() => !pending().some(sending), SEND_WAIT_MS);
    const messages = keptMessages(pending());
    // This save can still fail, and the data of an earlier one then stays: what was noted for that one stays too
    kept = [...new Set([...kept, ...messages.map((m) => m.client_id)])];
    noteChanged(kept, pending());
    return owned(messages.length > 0 ? messages : null);
  }

  async function saveComposer(inBackground = false): Promise<Owned<ComposerKeep> | null> {
    const source = composerHandoff.source;
    const now = (await (inBackground ? source?.snapshot() : source?.save())) ?? {};
    noteFiles((now.files ?? []).map((f) => f.id));
    return owned(now.draft === undefined && !now.files?.length ? null : now);
  }

  function restoreComposer({ server, user, value }: Owned<ComposerKeep>): void {
    for (const f of value.files ?? []) stash.claim(f.id);
    held.add({ server, user, kind: 'composer', value });
    noteFiles([]);
  }

  async function giveComposer(entry: Held & { kind: 'composer' }): Promise<void> {
    giving = entry;
    const files: File[] = [];
    const copies: string[] = [];
    const missing: StashedFile[] = [];
    for (const f of entry.value.files ?? []) {
      const data = await stash.get(f.id);
      if (!data) {
        missing.push(f);
        continue;
      }
      files.push(new File([data], f.name, { type: f.type, lastModified: f.lastModified }));
      copies.push(f.id);
    }
    if (giving !== entry) return;
    composerHandoff.restored = {
      draft: entry.value.draft ?? null,
      files,
      copies,
      taken: () => {
        giving = null;
        // What could not be read is tried again by a later start
        const rest = missing.length > 0 ? { ...entry, value: { files: missing } } : null;
        if (rest) unread.add(rest);
        held.replace(entry, rest);
      },
    };
  }

  function saveReply(): OwnedSince<Message> | null {
    const message = reply.get();
    keptReply = message?.id ?? null;
    return ownedSince(message);
  }

  function restoreReply({ server, user, value, save }: OwnedSince<Message>): void {
    if (!takeClosed('reply', value.id, save)) held.add({ server, user, kind: 'reply', value });
  }

  function saveEdit(): OwnedSince<EditKeep> | null {
    const id = ui.editing;
    keptEdit = id;
    const body = id ? editHandoff.body(id) : null;
    return ownedSince(!id || body === null || body === client.findMessage(id)?.body ? null : { id, body });
  }

  function restoreEdit({ server, user, value, save }: OwnedSince<EditKeep>): void {
    if (!takeClosed('edit', value.id, save)) held.add({ server, user, kind: 'edit', value });
  }

  /** Puts what is held for `who` back where it was; the rest stays held */
  function putBack(who: Owner): void {
    // A user ID is issued by one server, and the server's address may be written another way than before
    const mine = (x: Owner) => x.user === who.user;
    // The connection changed before the composer took it
    if (giving && !mine(giving)) {
      giving = null;
      composerHandoff.restored = null;
    }
    for (const entry of held.items.filter(mine)) {
      if (entry.kind === 'composer') {
        if (!giving && !unread.has(entry)) void giveComposer(entry);
        continue;
      }
      if (entry.kind === 'messages') addMessages(entry.value);
      else if (entry.kind === 'reply') {
        if (!reply.get()) reply.set(entry.value);
      } else if (!ui.editing) {
        editHandoff.restored = entry.value;
        ui.editing = entry.value.id;
      }
      held.replace(entry, null);
    }
  }

  /** Ends the work that quitting cuts off. On Android the app goes on until the install: also called twice there */
  async function interrupt(): Promise<void> {
    composerHandoff.source?.interrupt();
    // A send still waiting may arrive: shown as not known to be posted, without "send again"
    client.timeline().markSentUnknown();
    if (call.joined || call.joining || call.screen?.sharing || call.screen?.starting) {
      await call.leave(true, 'update');
      await client.callControlSettled();
    }
  }

  const removers = [
    // The last argument of `screen` and `keep`: for while the app is in the background, where its WebView may not run
    registry.screen<ScreenKeep>('screen', saveScreen, restoreScreen, saveScreen),
    registry.keep<Owned<KeptMessage[]>>(
      'messages',
      saveMessages,
      ({ server, user, value }) => held.add({ server, user, kind: 'messages', value: sinceKept(value) }),
      // Nothing of it in the background: unsent messages are on the device already
      () => null,
    ),
    registry.keep<Owned<ComposerKeep>>('composer', () => saveComposer(), restoreComposer, () => saveComposer(true)),
    registry.keep<OwnedSince<Message>>('reply', saveReply, restoreReply, saveReply),
    registry.keep<OwnedSince<EditKeep>>('edit', saveEdit, restoreEdit, saveEdit),
    registry.interrupt(interrupt),
    $effect.root(() => {
      const sends = $derived(client.timeline().pending.some(sending) || !!composerHandoff.source?.busy || pluginUploads.active);
      const calling = $derived(call.joined || call.joining || !!call.screen?.sharing || !!call.screen?.starting);
      $effect(() => registry.work('send', sends));
      $effect(() => registry.work('call', calling));
      $effect(() => {
        const who = owner();
        void held.items;
        if (who) untrack(() => putBack(who));
      });
      $effect(() => {
        if (kept.length > 0) noteChanged(kept, client.timeline().pending);
      });
      $effect(() => {
        if (keptReply === null || reply.get()?.id === keptReply) return;
        noteClosed('reply', keptReply);
        keptReply = null;
      });
      $effect(() => {
        if (keptEdit === null || ui.editing === keptEdit) return;
        noteClosed('edit', keptEdit);
        keptEdit = null;
      });
      // The restored text of an edit is for that edit only
      $effect(() => {
        if (editHandoff.restored && ui.editing !== editHandoff.restored.id) editHandoff.restored = null;
      });
      // What can change what is kept while the app is in the background. After the effects that note a closed reply
      // and edit: `changed()` saves them there and then, and they would no longer see that one was closed
      $effect(() => {
        void [reply.get()?.id, ui.editing, composerHandoff.source?.files];
        untrack(() => registry.changed());
      });
    }),
  ];

  // Drops the files nothing will ask for, once what this start restores is known
  void registry.start().then(() => stash.prune([...held.files(), ...awaitedFiles()]));

  return () => {
    for (const remove of removers) remove();
  };
}
