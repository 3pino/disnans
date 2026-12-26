// @vitest-environment jsdom
// What an update takes across the restart: saved by one "app" and restored by the next, through app-kit-web's registry
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { createUpdateRestart, type HookRequest } from '@3pino/app-kit-web/core/updateRestart';
import type { Message } from '../protocol/Message';
import type { PendingMessage } from '../stores/timeline.svelte';
import type { FileStash } from './stash';

vi.mock('../plugins/host.svelte', async () => ({ pluginHost: (await import('../../test-support/pluginViews.svelte')).pluginViews }));

const { pluginViews } = await import('../../test-support/pluginViews.svelte');
const { call } = await import('../call/instance.svelte');
const { client } = await import('../stores/client.svelte');
const { reply } = await import('../stores/reply.svelte');
const { ui } = await import('../stores/ui.svelte');
const { composerHandoff, editHandoff } = await import('./handoff.svelte');
const { startUpdateRestart } = await import('./register.svelte');
const { pluginUploads } = await import('./uploads.svelte');

type Saved = { state: Record<string, unknown> | null; keep: Record<string, unknown> | null };

/** The plugin's side of the webview: what `set_hooks` returns, and asking to save or interrupt */
function plugin(restore: Saved = { state: null, keep: null }) {
  let ask: (request: HookRequest) => void = () => {};
  const answers = new Map<number, (saved: Saved | undefined) => void>();
  const works: Record<string, boolean> = {};
  let id = 0;
  const registry = createUpdateRestart({
    available: () => true,
    async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      if (command === 'set_work') works[args!.kind as string] = args!.active as boolean;
      if (command === 'finish_hook') answers.get(args!.id as number)?.(args!.saved as Saved | undefined);
      return (command === 'set_hooks' ? { restored: true, ...restore } : undefined) as T;
    },
    async channel(onRequest) {
      ask = onRequest;
      return {};
    },
  });
  const request = (phase: HookRequest['phase']) =>
    new Promise<Saved | undefined>((resolve) => {
      answers.set(++id, resolve);
      ask({ id, phase });
    });
  return {
    registry,
    works,
    save: async () => (await request('save'))!,
    interrupt: async () => void (await request('interrupt')),
  };
}

function memoryStash(): FileStash & { files: Map<string, ArrayBuffer> } {
  const files = new Map<string, ArrayBuffer>();
  let n = 0;
  return {
    files,
    async put(file) {
      const id = `f${++n}`;
      files.set(id, await file.arrayBuffer());
      return id;
    },
    get: async (id) => files.get(id) ?? null,
    delete: async (id) => void files.delete(id),
    async prune(ids) {
      for (const id of [...files.keys()]) if (!ids.includes(id)) files.delete(id);
    },
  };
}

function message(client_id: string, over: Partial<PendingMessage> = {}): PendingMessage {
  return {
    id: client_id,
    client_id,
    author_id: 'me',
    reply_to: null,
    reply_preview: null,
    body: `body of ${client_id}`,
    attachments: [],
    reactions: [],
    created_at: 1,
    edited_at: null,
    card: null,
    bot: null,
    sent: false,
    failed: true,
    unknown: false,
    attachment_ids: [],
    silent: false,
    busy: false,
    ...over,
  };
}

const posted: Message = { ...message('m1'), id: 'm1' };
const pending = () => client.timeline().pending;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** What a new process has: nothing but what was saved */
function freshApp() {
  client.timeline().pending = [];
  client.timeline().messages = [];
  reply.clear();
  ui.restoreNav({ tab: 'chat', settingsSub: null, pluginSettings: null, panel: null, searchOpen: false }, []);
  ui.editing = null;
  editHandoff.restored = null;
  composerHandoff.source = null;
  composerHandoff.restored = null;
  pluginViews.reset();
}

let stop = () => {};
function start(restore?: Saved, stash = memoryStash()) {
  const p = plugin(restore);
  stop = startUpdateRestart(p.registry, stash);
  return { ...p, stash };
}

beforeEach(() => {
  localStorage.clear();
  freshApp();
});
afterEach(() => {
  stop();
  call.joined = false;
});

describe('saving and restoring', () => {
  it('brings back the tab, the settings page and its history', async () => {
    const first = start();
    await settle();
    ui.openReplyTree('m1');
    ui.openSettingsSub('call');
    const saved = await first.save();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(ui.navState()).toMatchObject({ tab: 'settings', settingsSub: 'call' });
    ui.back();
    expect(ui.panel).toEqual({ kind: 'replyTree', messageId: 'm1' });
  });

  it('saves nothing for the top of the chat', async () => {
    const first = start();
    await settle();
    expect(await first.save()).toEqual({ state: null, keep: null });
  });

  it('opens a plugin view once its plugin has loaded', async () => {
    const first = start();
    await settle();
    ui.openPluginView('files', 'explorer', null, true);
    const saved = await first.save();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(ui.panel).toBeNull();
    pluginViews.load('files', ['explorer']);
    flushSync();
    await settle();
    expect(ui.panel).toEqual({ kind: 'plugin', plugin: 'files', view: 'explorer', sessionId: null, full: true });
  });

  it('leaves the user where they went before the plugin loaded', async () => {
    const first = start();
    await settle();
    ui.openPluginView('files', 'explorer', null, true);
    const saved = await first.save();
    stop();
    freshApp();

    start(saved);
    await settle();
    ui.openSettings();
    pluginViews.load('files', ['explorer']);
    flushSync();
    await settle();
    expect(ui.panel).toBeNull();
  });

  it('keeps unsent messages without sending them, and no "send again" for one that may have arrived', async () => {
    const first = start();
    await settle();
    pending().push(
      message('failed'),
      message('unknown', { sent: true, failed: false, unknown: true }),
      message('in-flight', { sent: true, failed: false, busy: true }),
    );
    const saved = await first.save();
    stop();
    freshApp();

    const send = vi.spyOn(client, 'send');
    start(saved);
    await settle();
    expect(pending().map((p) => [p.client_id, p.failed, p.unknown, p.busy])).toEqual([
      ['failed', true, false, false],
      ['unknown', false, true, false],
      ['in-flight', false, true, false],
    ]);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  }, 10_000);

  it('waits for a send in progress, and does not keep it once posted', async () => {
    const first = start();
    await settle();
    pending().push(message('going', { sent: true, failed: false, busy: true }));
    const saving = first.save();
    setTimeout(() => client.timeline().discardPending('going'), 100);
    expect((await saving).keep).toBeNull();
  });

  it('does not bring back a message that was posted or discarded after it was saved (Android goes on running)', async () => {
    const first = start();
    await settle();
    pending().push(message('a'), message('b'), message('c'));
    const saved = await first.save();
    flushSync();
    client.timeline().discardPending('a');
    pending()[0].busy = true;
    pending()[0].failed = false;
    flushSync();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(pending().map((p) => [p.client_id, p.failed, p.unknown])).toEqual([
      ['b', false, true],
      ['c', true, false],
    ]);
  });

  it('offers "send again" for a message that turned out not to be posted after it was saved', async () => {
    const first = start();
    await settle();
    pending().push(message('a', { sent: true, failed: false, unknown: true }));
    const saved = await first.save();
    flushSync();
    Object.assign(pending()[0], { sent: false, failed: true, unknown: false });
    flushSync();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(pending().map((p) => [p.failed, p.unknown])).toEqual([[true, false]]);
  });

  it('keeps the reply target and the edit that was open', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    editHandoff.connect('m1', () => 'changed but not saved');
    const saved = await first.save();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(reply.get()?.id).toBe('m1');
    expect(ui.editing).toBe('m1');
    expect(editHandoff.body('m1')).toBe('changed but not saved');
    ui.editing = null;
    flushSync();
    expect(editHandoff.restored).toBeNull();
  });

  it('keeps the files of the composer until it takes them, also across a second save', async () => {
    const stash = memoryStash();
    const first = start(undefined, stash);
    await settle();
    composerHandoff.connect({
      uploading: false,
      interrupt: () => {},
      async save() {
        const id = (await stash.put(new File(['picture'], 'a.png', { type: 'image/png' })))!;
        return { files: [{ id, name: 'a.png', type: 'image/png', lastModified: 5 }] };
      },
    });
    const saved = await first.save();
    stop();
    freshApp();

    // The composer is not there yet: what was restored is saved again
    const second = start(saved, stash);
    await settle();
    const again = await second.save();
    expect(again.keep?.composer).toEqual(saved.keep?.composer);
    const restored = composerHandoff.restored!;
    expect(restored.files.map((f) => [f.name, f.type, f.lastModified, f.size])).toEqual([['a.png', 'image/png', 5, 7]]);
    restored.taken();
    await settle();
    expect(stash.files.size).toBe(0);
    expect((await second.save()).keep).toBeNull();
  });
});

describe('work in progress', () => {
  it('registers a send and a call, and ends them when the update interrupts', async () => {
    const app = start();
    await settle();
    expect(app.works).toEqual({ send: false, call: false });

    pending().push(message('going', { sent: true, failed: false, busy: true }));
    call.joined = true;
    flushSync();
    expect(app.works).toEqual({ send: true, call: true });

    const leave = vi.spyOn(call, 'leave').mockImplementation(() => {
      call.joined = false;
    });
    await app.interrupt();
    // Android asks twice
    await app.interrupt();
    flushSync();
    expect(leave).toHaveBeenCalledTimes(1);
    expect(pending()[0].unknown).toBe(true);
    expect(app.works).toEqual({ send: false, call: false });
    leave.mockRestore();
  });

  it('counts an upload of a plugin as sending', async () => {
    const app = start();
    await settle();
    let finish!: () => void;
    const uploading = pluginUploads.track(() => new Promise<void>((resolve) => (finish = resolve)));
    flushSync();
    expect(app.works.send).toBe(true);
    finish();
    await uploading;
    flushSync();
    expect(app.works.send).toBe(false);
  });

  it('counts an upload of the composer as sending', async () => {
    const app = start();
    await settle();
    const interrupt = vi.fn();
    composerHandoff.connect({ uploading: true, interrupt, save: async () => ({}) });
    flushSync();
    expect(app.works.send).toBe(true);
    await app.interrupt();
    expect(interrupt).toHaveBeenCalled();
  });
});
