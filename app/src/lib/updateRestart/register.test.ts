// @vitest-environment jsdom
// What an update takes across the restart: saved by one "app" and restored by the next, through app-kit-web's registry
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { createUpdateRestart, type HookRequest } from '@3pino/app-kit-web/core/updateRestart';
import type { Message } from '../protocol/Message';
import type { User } from '../protocol/User';
import type { PendingMessage } from '../stores/timeline.svelte';
import type { FileStash } from './stash';

vi.mock('../plugins/host.svelte', async () => ({ pluginHost: (await import('../../test-support/pluginViews.svelte')).pluginViews }));

const { pluginViews } = await import('../../test-support/pluginViews.svelte');
const { call } = await import('../call/instance.svelte');
const { applyServerUrl, getServerUrl } = await import('../config');
const { client } = await import('../stores/client.svelte');
const { reply } = await import('../stores/reply.svelte');
const { ui } = await import('../stores/ui.svelte');
const { composerHandoff, editHandoff } = await import('./handoff.svelte');
const { holdForReload, startUpdateRestart } = await import('./register.svelte');
const { pluginUploads } = await import('./uploads.svelte');

type Saved = { state: Record<string, unknown> | null; keep: Record<string, unknown> | null };

/** The plugin's side of the webview: what `set_hooks` returns, and asking to save or interrupt */
function plugin(restore: Saved = { state: null, keep: null }) {
  let ask: (request: HookRequest) => void = () => {};
  const answers = new Map<number, (saved: Saved | undefined) => void>();
  const works: Record<string, boolean> = {};
  let id = 0;
  let hidden = false;
  let watcher = () => {};
  /** What was handed over while in the background; null when withdrawn */
  let snapshot: Saved | null = null;
  const registry = createUpdateRestart({
    available: () => true,
    hidden: () => hidden,
    watch: (listener) => void (watcher = listener),
    async invoke<T>(command: string, args?: Record<string, unknown>): Promise<T> {
      if (command === 'set_work') works[args!.kind as string] = args!.active as boolean;
      if (command === 'set_snapshot') snapshot = args!.saved as Saved | null;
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
    goBackground: () => {
      hidden = true;
      watcher();
    },
    snapshot: () => snapshot,
    save: async () => (await request('save'))!,
    interrupt: async () => void (await request('interrupt')),
  };
}

function memoryStash(): FileStash & { files: Map<string, ArrayBuffer>; restart(): void } {
  const files = new Map<string, ArrayBuffer>();
  const inUse = new Set<string>();
  let n = 0;
  return {
    files,
    /** A new run uses nothing yet */
    restart: () => inUse.clear(),
    async put(file) {
      const id = `f${++n}`;
      inUse.add(id);
      files.set(id, await file.arrayBuffer());
      return id;
    },
    get: async (id) => files.get(id) ?? null,
    delete: async (id) => void files.delete(id),
    claim: (id) => void inUse.add(id),
    async prune(keep) {
      for (const id of [...files.keys()]) if (!keep.includes(id) && !inUse.has(id)) files.delete(id);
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

const user = (id: string): User => ({ id, login_name: id, display_name: id, avatar_url: null, created_at: 0 });
const posted: Message = { ...message('m1'), id: 'm1' };
const pending = () => client.timeline().pending;
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const picture = () => new File(['picture'], 'a.png', { type: 'image/png' });

const editors: (() => void)[] = [];
/** An editor of message `id`, gone with the process */
function openEditor(id: string, body: () => string) {
  const source = editHandoff.connect(id, body);
  editors.push(source.remove);
  return source;
}

/** What a new process has: nothing but what was saved */
function freshApp() {
  for (const remove of editors.splice(0)) remove();
  client.me = user('me');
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
  stop();
  stash.restart();
  const p = plugin(restore);
  stop = startUpdateRestart(p.registry, stash);
  return { ...p, stash };
}

/** A composer that holds one file which is not attached */
function composerWithFile(stash: FileStash) {
  const save = async () => {
    const id = (await stash.put(picture()))!;
    return { files: [{ id, name: 'a.png', type: 'image/png', lastModified: 5 }] };
  };
  composerHandoff.connect({ busy: false, files: '', interrupt: () => {}, save, snapshot: save });
}

beforeEach(() => {
  localStorage.clear();
  freshApp();
});
afterEach(() => {
  stop();
  call.joined = false;
  client.me = null;
  applyServerUrl(null);
});

describe('saving and restoring', () => {
  it('brings back the tab, the settings page and its history', async () => {
    const first = start();
    await settle();
    ui.openReplyTree('m1');
    ui.openSettingsSub('call');
    const saved = await first.save();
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
    freshApp();

    start(saved);
    await settle();
    ui.openSettings();
    pluginViews.load('files', ['explorer']);
    flushSync();
    await settle();
    expect(ui.panel).toBeNull();
  });

  /** The messages as a released version (up to v0.2.98) put them into an update */
  function released(...messages: [string, boolean][]): Saved {
    const value = messages.map(([client_id, unknown]) => ({
      client_id, author_id: 'me', body: `body of ${client_id}`, reply_to: null, reply_preview: null, created_at: 1, silent: false, unknown,
    }));
    return { state: null, keep: { messages: { server: getServerUrl(), user: 'me', value } } };
  }

  it('leaves unsent messages out: they are on the device already', async () => {
    const first = start();
    await settle();
    pending().push(message('failed'), message('unknown', { sent: true, failed: false, unknown: true }));
    expect((await first.save()).keep).toBeNull();
  });

  it('brings back what a released version kept without sending it, and no "send again" for what may have arrived', async () => {
    const send = vi.spyOn(client, 'send');
    start(released(['failed', false], ['unknown', true]));
    await settle();
    expect(pending().map((p) => [p.client_id, p.failed, p.unknown, p.busy])).toEqual([
      ['failed', true, false, false],
      ['unknown', false, true, false],
    ]);
    expect(send).not.toHaveBeenCalled();
    send.mockRestore();
  });

  it('hands over what it holds in the background without waiting for sends, and again as that changes', async () => {
    const first = start();
    await settle();
    pending().push(message('going', { sent: true, failed: false, busy: true }));
    reply.set(posted);
    flushSync();
    first.goBackground();
    await settle();
    const kept = first.snapshot()!.keep!;
    expect(kept.reply).toMatchObject({ value: { id: 'm1' } });

    // Posted while in the background
    client.timeline().discardPending('going');
    reply.clear();
    flushSync();
    await settle();
    expect(first.snapshot()).toEqual({ state: null, keep: null });
  });

  it('waits for a send in progress, and does not keep it once posted', async () => {
    const first = start();
    await settle();
    pending().push(message('going', { sent: true, failed: false, busy: true }));
    const saving = first.save();
    setTimeout(() => client.timeline().discardPending('going'), 100);
    expect((await saving).keep).toBeNull();
  });

  it('follows what a released version noted after its save (Android went on running)', async () => {
    localStorage.setItem('disnans.update.messages', JSON.stringify({ a: 'gone', b: 'unknown', c: 'failed' }));
    start(released(['a', false], ['b', false], ['c', true]));
    await settle();
    expect(pending().map((p) => [p.client_id, p.failed, p.unknown])).toEqual([
      ['b', false, true],
      ['c', true, false],
    ]);
    expect(localStorage.getItem('disnans.update.messages')).toBeNull();
  });

  it('keeps the reply target and the edit that was open', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'changed but not saved');
    const saved = await first.save();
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

  it('does not bring back a reply or an edit that was closed after the save (Android goes on running)', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'the old text');
    const saved = await first.save();
    flushSync();
    // Sent, and saved: then the same message is opened once more
    reply.clear();
    ui.editing = null;
    flushSync();
    ui.editing = 'm1';
    flushSync();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(reply.get()).toBeNull();
    expect(ui.editing).toBeNull();
  });

  it('does not bring back a reply to a message deleted while in the background, after a save (Android)', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    flushSync();
    first.goBackground();
    await settle();
    const saved = await first.save();
    flushSync();
    reply.drop('m1');
    flushSync();
    await settle();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(reply.get()).toBeNull();
  });

  it('keeps what was noted since a save when a later one fails and leaves its data (Android)', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'the old text');
    const saved = await first.save();
    flushSync();
    // The install is cancelled. The reply is sent, the edit saved
    reply.clear();
    ui.editing = null;
    flushSync();
    // The next update cannot save what is in the composer, so the data of the first save stays
    const save = () => Promise.reject(new Error('not put aside'));
    composerHandoff.connect({ busy: false, files: '', interrupt: () => {}, save, snapshot: save });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await first.save();
    flushSync();
    vi.restoreAllMocks();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(reply.get()).toBeNull();
    expect(ui.editing).toBeNull();
  });

  it('brings back a reply and an edit that a later save kept again', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    const editor = openEditor('m1', () => 'the old text');
    await first.save();
    flushSync();
    reply.clear();
    ui.editing = null;
    editor.remove();
    flushSync();
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'typed again');
    const saved = await first.save();
    stop();
    freshApp();

    start(saved);
    await settle();
    expect(reply.get()?.id).toBe('m1');
    expect(editHandoff.body('m1')).toBe('typed again');
  });

  it('saves the text of the editor typed in last, when a message is being edited in two places', async () => {
    const first = start();
    await settle();
    client.timeline().messages = [posted];
    ui.editing = 'm1';
    const texts = { chat: posted.body, panel: posted.body };
    const chat = editHandoff.connect('m1', () => texts.chat);
    // A reply tree opened and closed again, then typing in the chat
    editHandoff.connect('m1', () => texts.panel).remove();
    texts.chat = 'typed in the chat';
    chat.typed();
    expect((await first.save()).keep?.edit).toMatchObject({ value: { body: 'typed in the chat' } });

    const panel = editHandoff.connect('m1', () => texts.panel);
    expect((await first.save()).keep?.edit).toMatchObject({ value: { body: 'typed in the chat' } });
    texts.panel = 'typed in the panel';
    panel.typed();
    expect((await first.save()).keep?.edit).toMatchObject({ value: { body: 'typed in the panel' } });
    chat.remove();
    panel.remove();
  });

  it('keeps the files of the composer until it takes them, also across a normal restart', async () => {
    const stash = memoryStash();
    const first = start(undefined, stash);
    await settle();
    composerWithFile(stash);
    const saved = await first.save();
    freshApp();

    // The composer is not there yet, and the app is quit and started again: the plugin gives nothing this time
    start(saved, stash);
    await settle();
    freshApp();
    const third = start(undefined, stash);
    await settle();
    const restored = composerHandoff.restored!;
    expect(restored.files.map((f) => [f.name, f.type, f.lastModified, f.size])).toEqual([['a.png', 'image/png', 5, 7]]);
    expect(restored.copies).toEqual([...stash.files.keys()]);
    restored.taken();
    await settle();
    // The composer drops each copy itself, once attached or removed
    expect(stash.files.size).toBe(1);
    expect((await third.save()).keep).toBeNull();
    // Taken: not given again
    freshApp();
    start(undefined, stash);
    await settle();
    expect(composerHandoff.restored).toBeNull();
    expect(stash.files.size).toBe(0);
  });

  it('keeps a file that cannot be read, to try again at a later start', async () => {
    const stash = memoryStash();
    const first = start(undefined, stash);
    await settle();
    composerWithFile(stash);
    const saved = await first.save();
    freshApp();

    const get = stash.get;
    stash.get = async () => null;
    start(saved, stash);
    await settle();
    expect(composerHandoff.restored!.files).toEqual([]);
    composerHandoff.restored!.taken();
    composerHandoff.restored = null;
    await settle();
    expect(composerHandoff.restored).toBeNull();
    expect(stash.files.size).toBe(1);

    stash.get = get;
    freshApp();
    start(undefined, stash);
    await settle();
    expect(composerHandoff.restored!.files.map((f) => f.name)).toEqual(['a.png']);
  });

  it('brings back the reply, the edit and the files after a reload for another address, only once', async () => {
    const stash = memoryStash();
    start(undefined, stash);
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'changed');
    composerWithFile(stash);

    const commit = await holdForReload();
    // This run does not put them back to itself
    await settle();
    expect(composerHandoff.restored).toBeNull();
    commit();

    freshApp();
    start(undefined, stash);
    await settle();
    expect(reply.get()?.id).toBe('m1');
    expect(ui.editing).toBe('m1');
    expect(editHandoff.restored).toEqual({ id: 'm1', body: 'changed' });
    expect(composerHandoff.restored!.files.map((f) => f.name)).toEqual(['a.png']);
    composerHandoff.restored!.taken();
    await settle();

    freshApp();
    start(undefined, stash);
    await settle();
    expect(reply.get()).toBeNull();
    expect(composerHandoff.restored).toBeNull();
  });

  it('does not reload while a file of the composer is not written', async () => {
    start();
    await settle();
    const fail = () => Promise.reject(new Error('not put aside'));
    composerHandoff.connect({ busy: false, files: '', interrupt: () => {}, save: fail, snapshot: fail });
    await expect(holdForReload()).rejects.toThrow('添付の未保存');
  });

  it('keeps what was typed for another user until that one is connected, however the address is written', async () => {
    const stash = memoryStash();
    const first = start(undefined, stash);
    await settle();
    client.timeline().messages = [posted];
    reply.set(posted);
    ui.editing = 'm1';
    openEditor('m1', () => 'changed');
    composerWithFile(stash);
    const saved = await first.save();

    freshApp();
    client.me = user('other');
    const app = start(saved, stash);
    await settle();
    expect(reply.get()).toBeNull();
    expect(ui.editing).toBeNull();
    expect(composerHandoff.restored).toBeNull();
    expect((await app.save()).keep).toBeNull();
    localStorage.removeItem('disnans.update.held');

    freshApp();
    client.me = null;
    applyServerUrl('http://other');
    start(saved, stash);
    await settle();
    // Nobody is connected yet
    expect(reply.get()).toBeNull();
    client.me = user('me');
    flushSync();
    await settle();
    expect(reply.get()?.id).toBe('m1');
    expect(ui.editing).toBe('m1');
    expect(composerHandoff.restored!.files).toHaveLength(1);
  });

  it('drops the files nothing names any more, and keeps those of a save that is still to be restored', async () => {
    const stash = memoryStash();
    await stash.put(picture()); // left by an upload that was cut off
    const first = start(undefined, stash);
    await settle();
    expect(stash.files.size).toBe(0);

    composerWithFile(stash);
    await first.save();
    // Android: the screen is opened again before the install, and gets nothing
    freshApp();
    start(undefined, stash);
    await settle();
    expect(stash.files.size).toBe(1);

    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 25 * 60 * 60 * 1000);
    freshApp();
    start(undefined, stash);
    await settle();
    vi.useRealTimers();
    expect(stash.files.size).toBe(0);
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

  it('counts an upload or a command of the composer as sending', async () => {
    const app = start();
    await settle();
    const interrupt = vi.fn();
    composerHandoff.connect({ busy: true, files: '', interrupt, save: async () => ({}), snapshot: async () => ({}) });
    flushSync();
    expect(app.works.send).toBe(true);
    await app.interrupt();
    expect(interrupt).toHaveBeenCalled();
  });
});
