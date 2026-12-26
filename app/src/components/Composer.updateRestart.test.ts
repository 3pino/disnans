// @vitest-environment jsdom
// The composer's part of an update: what it saves before the app quits, and what it takes back at the next start
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Composer from './Composer.svelte';
import { uploadFile } from '../lib/api';
import { applyServerUrl } from '../lib/config';
import { client } from '../lib/stores/client.svelte';
import { composerHandoff } from '../lib/updateRestart/handoff.svelte';
import { fileStash } from '../lib/updateRestart/stash';
import { runSlashCommand } from '../lib/slashCommands.svelte';
import { ui } from '../lib/stores/ui.svelte';
import type { SharedStorage } from '../lib/sharedStorage';

/** The shared drafts (Tauri), for a test that sets them; without, the drafts are the browser's own */
const shared = vi.hoisted(() => ({ storage: null as SharedStorage | null }));
vi.mock('../lib/desktopStorage', async (original) => ({
  ...(await original<typeof import('../lib/desktopStorage')>()),
  isDesktopStorageSupported: () => shared.storage !== null,
  getDesktopSharedStorage: () => shared.storage,
}));
vi.mock('../lib/api', () => ({ uploadFile: vi.fn() }));
vi.mock('../lib/updateRestart/stash', () => ({
  fileStash: { put: vi.fn(async () => 'f1'), delete: vi.fn(async () => {}), claim: vi.fn() },
}));
vi.mock('../lib/slashCommands.svelte', async (original) => ({
  ...(await original<typeof import('../lib/slashCommands.svelte')>()),
  runSlashCommand: vi.fn(),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
const editor = () => target.querySelector<HTMLElement>('.message-input-rich')!;
const draft = () => Object.entries(localStorage).find(([key]) => key.startsWith('disnans.draft.'))?.[1];

beforeEach(() => {
  localStorage.clear();
  vi.mocked(uploadFile).mockReset();
  vi.mocked(fileStash.put).mockClear();
  // An upload that does not finish
  vi.mocked(uploadFile).mockReturnValue({ promise: new Promise(() => {}), abort: vi.fn() });
  client.me = { id: 'u1', login_name: 'me', display_name: 'me', avatar_url: null, created_at: 0 };
  target = document.createElement('div');
  document.body.append(target);
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target.remove();
  composerHandoff.restored = null;
  client.me = null;
  shared.storage = null;
});

function render(): void {
  instance = mount(Composer, { target, props: { placeholder: '' } });
  flushSync();
}

describe('the composer across an update', () => {
  it('takes back the draft that could not be saved and the files that were not attached', async () => {
    const taken = vi.fn();
    composerHandoff.restored = { draft: 'kept text', files: [new File(['x'], 'a.png', { type: 'image/png' })], copies: ['old'], taken };
    render();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(composerHandoff.restored).toBeNull();
    expect(editor().textContent).toContain('kept text');
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
    expect(vi.mocked(uploadFile).mock.calls[0][0].name).toBe('a.png');
    // Its copy is taken over, not written again
    expect(fileStash.claim).toHaveBeenCalledWith('old');
    expect(fileStash.put).not.toHaveBeenCalled();
  });

  it('saves the draft, and puts aside a file that is still uploading', async () => {
    composerHandoff.restored = { draft: 'being written', files: [new File(['x'], 'a.png', { type: 'image/png' })], copies: [], taken: vi.fn() };
    render();
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
    const source = composerHandoff.source!;
    flushSync();
    expect(source.busy).toBe(true);
    const kept = await source.save();
    expect(kept.files).toEqual([{ id: 'f1', name: 'a.png', type: 'image/png', lastModified: expect.any(Number) }]);
    expect(kept.draft).toBeUndefined();
    expect(draft()).toContain('being written');
    expect(fileStash.put).toHaveBeenCalledOnce();
    expect(source.busy).toBe(false);
  }, 10_000);

  it('fails to save when a file that is not attached cannot be put aside', async () => {
    vi.mocked(fileStash.put).mockResolvedValue(null);
    composerHandoff.restored = { draft: null, files: [new File(['x'], 'a.png', { type: 'image/png' })], copies: [], taken: vi.fn() };
    render();
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
    await expect(composerHandoff.source!.save()).rejects.toThrow('not put aside');
    // The screen says why the update does not go on
    expect(ui.toasts.map((t) => [t.text, t.kind])).toContainEqual(['添付できていないファイルがあるため更新できません', 'error']);
  }, 10_000);

  it('writes no draft while in the background, and carries the text only when what is stored differs', async () => {
    composerHandoff.restored = { draft: 'being written', files: [], copies: [], taken: vi.fn() };
    render();
    await vi.waitFor(() => expect(draft()).toContain('being written'));
    const source = composerHandoff.source!;
    expect(await source.snapshot()).toEqual({});

    // As another client would leave it: it stays
    const key = Object.keys(localStorage).find((k) => k.startsWith('disnans.draft.'))!;
    localStorage.setItem(key, 'newer');
    expect((await source.snapshot()).draft).toContain('being written');
    expect(draft()).toBe('newer');
  });

  it('carries the text when the shared draft cannot be read, as the copy on the device answers then', async () => {
    const read = vi.fn(async () => ({ value: 'typed', status: 'legacy-fallback' as 'legacy-fallback' | 'shared' }));
    shared.storage = { getDraft: async () => 'typed', getDraftWithStatus: read, setDraft: async () => ({ status: 'shared' }) } as unknown as SharedStorage;
    applyServerUrl('https://chat.example');
    render();
    // Shown once the draft is read; the plain input here, as the text cannot be laid out in a test
    await vi.waitFor(() => expect(target.querySelector('textarea')?.value).toBe('typed'));
    const source = composerHandoff.source!;
    expect((await source.snapshot()).draft).toContain('typed');

    read.mockResolvedValue({ value: 'typed', status: 'shared' });
    expect(await source.snapshot()).toEqual({});
  });

  it('counts a command that is running as work in progress', async () => {
    let finish!: () => void;
    vi.mocked(runSlashCommand).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    client.ready = true;
    composerHandoff.restored = { draft: '/vc-join', files: [], copies: [], taken: vi.fn() };
    render();
    await vi.waitFor(() => expect(editor().textContent).toContain('/vc-join'));
    expect(composerHandoff.source!.busy).toBe(false);
    target.querySelector<HTMLButtonElement>('button[aria-label="送信"]')!.click();
    await vi.waitFor(() => expect(composerHandoff.source!.busy).toBe(true));
    finish();
    await vi.waitFor(() => expect(composerHandoff.source!.busy).toBe(false));
    client.ready = false;
  });
});
