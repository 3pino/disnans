// @vitest-environment jsdom
// The composer's part of an update: what it saves before the app quits, and what it takes back at the next start
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Composer from './Composer.svelte';
import { uploadFile } from '../lib/api';
import { client } from '../lib/stores/client.svelte';
import { composerHandoff } from '../lib/updateRestart/handoff.svelte';
import { fileStash } from '../lib/updateRestart/stash';

vi.mock('../lib/api', () => ({ uploadFile: vi.fn() }));
vi.mock('../lib/updateRestart/stash', () => ({ fileStash: { put: vi.fn(async () => 'f1'), delete: vi.fn(async () => {}) } }));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
const editor = () => target.querySelector<HTMLElement>('.message-input-rich')!;
const draft = () => Object.entries(localStorage).find(([key]) => key.startsWith('disnans.draft.'))?.[1];

beforeEach(() => {
  localStorage.clear();
  vi.mocked(uploadFile).mockReset();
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
});

function render(): void {
  instance = mount(Composer, { target, props: { placeholder: '' } });
  flushSync();
}

describe('the composer across an update', () => {
  it('takes back the draft that could not be saved and the files that were not attached', async () => {
    const taken = vi.fn();
    composerHandoff.restored = { draft: 'kept text', files: [new File(['x'], 'a.png', { type: 'image/png' })], taken };
    render();
    await vi.waitFor(() => expect(taken).toHaveBeenCalledOnce());
    expect(composerHandoff.restored).toBeNull();
    expect(editor().textContent).toContain('kept text');
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
    expect(vi.mocked(uploadFile).mock.calls[0][0].name).toBe('a.png');
  });

  it('saves the draft, and puts aside a file that is still uploading', async () => {
    composerHandoff.restored = { draft: 'being written', files: [new File(['x'], 'a.png', { type: 'image/png' })], taken: vi.fn() };
    render();
    await vi.waitFor(() => expect(uploadFile).toHaveBeenCalledOnce());
    const source = composerHandoff.source!;
    flushSync();
    expect(source.uploading).toBe(true);
    const kept = await source.save();
    expect(kept.files).toEqual([{ id: 'f1', name: 'a.png', type: 'image/png', lastModified: expect.any(Number) }]);
    expect(kept.draft).toBeUndefined();
    expect(draft()).toContain('being written');
    expect(fileStash.put).toHaveBeenCalledOnce();
    expect(source.uploading).toBe(false);
  }, 10_000);
});
