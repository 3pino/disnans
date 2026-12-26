// What an update takes across the restart (tauri-plugin-update-restart, through app-kit-web's updateRestart): the
// screen, what was typed and not posted, and the work in progress. Registered once, as the app starts.
//
// The names and the shapes of the saved values are read by the next version of the app: only change them so that it
// still reads what an older one wrote.
import { untrack } from 'svelte';
import { updateRestart, type UpdateRestart } from '@3pino/app-kit-web/core/updateRestart';
import { call } from '../call/instance.svelte';
import { markdownTreeOf } from '../transport/markdownTree';
import type { NavState, Panel } from '../navHistory';
import { HOME, sameNav } from '../navHistory';
import { pluginHost } from '../plugins/host.svelte';
import type { Message } from '../protocol/Message';
import { client } from '../stores/client.svelte';
import { reply } from '../stores/reply.svelte';
import { ui } from '../stores/ui.svelte';
import { composerHandoff, editHandoff, type ComposerKeep, type EditKeep, type StashedFile } from './handoff.svelte';
import { forgetChanged, keptMessages, noteChanged, restoredMessages, sending, type KeptMessage } from './messages';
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

/** Registers everything with `registry`. The returned function takes it all away (for tests) */
export function startUpdateRestart(registry: UpdateRestart = updateRestart, stash: FileStash = fileStash): () => void {
  /** The messages that were saved last, followed until the app quits (see messages.ts) */
  let kept = $state.raw<string[]>([]);
  /** What was restored for the composer and it has not taken yet: saved again until then */
  let waiting: ComposerKeep | null = null;

  async function saveMessages(): Promise<KeptMessage[] | null> {
    const pending = () => client.timeline().pending;
    await waitUntil(() => !pending().some(sending), SEND_WAIT_MS);
    const messages = keptMessages(pending());
    forgetChanged();
    kept = messages.map((m) => m.client_id);
    return messages.length > 0 ? messages : null;
  }

  function restoreMessages(messages: KeptMessage[]): void {
    const timeline = client.timeline();
    for (const message of restoredMessages(messages, timeline.pending)) {
      timeline.addPending(message);
      void markdownTreeOf(message.body).then((tree) => {
        const p = timeline.pending.find((x) => x.client_id === message.client_id);
        if (tree && p) p.markdown = tree;
      });
    }
  }

  async function saveComposer(): Promise<ComposerKeep | null> {
    const now = (await composerHandoff.source?.save()) ?? {};
    const draft = now.draft ?? waiting?.draft;
    const files: StashedFile[] = [...(waiting?.files ?? []), ...(now.files ?? [])];
    await stash.prune(files.map((f) => f.id));
    if (draft === undefined && files.length === 0) return null;
    return { ...(draft === undefined ? {} : { draft }), ...(files.length > 0 ? { files } : {}) };
  }

  async function restoreComposer(keep: ComposerKeep): Promise<void> {
    waiting = keep;
    const files: File[] = [];
    for (const f of keep.files ?? []) {
      const data = await stash.get(f.id);
      if (data) files.push(new File([data], f.name, { type: f.type, lastModified: f.lastModified }));
    }
    composerHandoff.restored = {
      draft: keep.draft ?? null,
      files,
      taken: () => {
        waiting = null;
        for (const f of keep.files ?? []) void stash.delete(f.id);
      },
    };
  }

  function saveEdit(): EditKeep | null {
    const id = ui.editing;
    if (!id) return null;
    const body = editHandoff.body(id);
    return body === null || body === client.findMessage(id)?.body ? null : { id, body };
  }

  function restoreEdit(edit: EditKeep): void {
    editHandoff.restored = edit;
    ui.editing = edit.id;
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
    registry.screen<ScreenKeep>('screen', saveScreen, restoreScreen),
    registry.keep<KeptMessage[]>('messages', saveMessages, restoreMessages),
    registry.keep<ComposerKeep>('composer', saveComposer, restoreComposer),
    registry.keep<Message>('reply', () => reply.get(), (message) => reply.set(message)),
    registry.keep<EditKeep>('edit', saveEdit, restoreEdit),
    registry.interrupt(interrupt),
    $effect.root(() => {
      const sends = $derived(client.timeline().pending.some(sending) || !!composerHandoff.source?.uploading || pluginUploads.active);
      const calling = $derived(call.joined || call.joining || !!call.screen?.sharing || !!call.screen?.starting);
      $effect(() => registry.work('send', sends));
      $effect(() => registry.work('call', calling));
      $effect(() => {
        if (kept.length > 0) noteChanged(kept, client.timeline().pending);
      });
      // The restored text of an edit is for that edit only
      $effect(() => {
        if (editHandoff.restored && ui.editing !== editHandoff.restored.id) editHandoff.restored = null;
      });
    }),
  ];

  return () => {
    for (const remove of removers) remove();
  };
}
