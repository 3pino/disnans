// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { SharedEntry } from '../lib/protocol/SharedEntry';
import type { Block, Inline } from '../lib/markdown';
import { sharedIndex } from '../lib/stores/sharedIndex.svelte';
import { fileUrl } from '../lib/config';

// 大きさと更新時刻（添付は投稿の時刻）が同じまま上書きされる
let version = 'v1';
const entry = (): SharedEntry & { version: string } => ({ name: 'p.webp', path: 'attachments/p.webp', kind: 'file', size: 3, modified: 0, mime: 'image/webp', message_id: 'm1', file_id: 'F1', version });
vi.mock('../lib/transport/shared', () => ({ sharedApi: { list: async () => [entry()] } }));

const { default: Markdown } = await import('./Markdown.svelte');

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
beforeEach(() => {
  version = 'v1';
  sharedIndex.clear();
  target = document.createElement('div');
  document.body.appendChild(target);
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target?.remove();
  target = undefined;
});

const embed: Inline = { type: 'fileLink', path: 'attachments/p.webp', alias: null, embed: true };
const tree: Block[] = [{ type: 'paragraph', lines: [[embed]] }];
const shown = () => target!.querySelector('img')?.getAttribute('src');

describe('開いたままの画面の、上書きされた添付', () => {
  it('変更が届くと、新しい版の URL で読み直す', async () => {
    instance = mount(Markdown, { target: target!, props: { body: '', markdown: tree } });
    flushSync();
    await vi.waitFor(() => expect(shown()).toBe(fileUrl('F1', 'v1')));
    version = 'v2';
    sharedIndex.invalidate('attachments/p.webp');
    await vi.waitFor(() => expect(shown()).toBe(fileUrl('F1', 'v2')));
  });

  it('読めなかった画像も、上書きされたら、また読む', async () => {
    instance = mount(Markdown, { target: target!, props: { body: '', markdown: tree } });
    flushSync();
    await vi.waitFor(() => expect(shown()).toBe(fileUrl('F1', 'v1')));
    target!.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(target!.querySelector('.file-link-missing')).not.toBeNull();
    version = 'v2';
    sharedIndex.invalidate('attachments/p.webp');
    await vi.waitFor(() => expect(shown()).toBe(fileUrl('F1', 'v2')));
    expect(target!.querySelector('.file-link-missing')).toBeNull();
  });
});
