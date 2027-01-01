// @vitest-environment jsdom
// What another app shared, when it is there before the composer's editor is
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Composer from './Composer.svelte';
import { draftKey, saveDraft } from '../lib/drafts';
import { client } from '../lib/stores/client.svelte';
import { shareInbox } from '../lib/stores/shareInbox.svelte';

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement;
// The plain input here, as a saved text cannot be laid out in a test
const written = () => target.querySelector('textarea')?.value;

beforeEach(() => {
  localStorage.clear();
  client.me = { id: 'u1', login_name: 'me', display_name: 'me', avatar_url: null, created_at: 0 };
  target = document.createElement('div');
  document.body.append(target);
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target.remove();
  shareInbox.take();
  client.me = null;
});

describe('a text shared to the app while it was closed', () => {
  it('is added to the saved draft', async () => {
    saveDraft(draftKey('u1'), 'saved draft');
    shareInbox.push([], 'shared text');
    instance = mount(Composer, { target, props: { placeholder: '' } });
    flushSync();
    await vi.waitFor(() => expect(written()).toBe('saved draft\nshared text'));
  });
});
