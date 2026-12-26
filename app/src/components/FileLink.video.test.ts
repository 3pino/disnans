// @vitest-environment jsdom
// 本文の動画の添付: サムネイルは出さず（押すまで読まない）、カードかリンクを押すと拡大表示で再生する。前後はチャットの画像と動画
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import type { SharedEntry } from '../lib/protocol/SharedEntry';
import type { Message } from '../lib/protocol/Message';
import type { Block, Inline } from '../lib/markdown';
import { sharedIndex } from '../lib/stores/sharedIndex.svelte';
import { client } from '../lib/stores/client.svelte';
import { setLinkOpener } from '../lib/linkOpener.svelte';
import { adjacentItem } from '../lib/lightbox';
import { ui } from '../lib/stores/ui.svelte';

const attachment = (name: string, mime: string, id: string): SharedEntry => ({
  name,
  path: `attachments/${name}`,
  kind: 'file',
  size: 3_000_000,
  modified: 0,
  mime,
  message_id: null,
  file_id: id,
});
const list = vi.fn(async (): Promise<SharedEntry[]> => [
  attachment('clip.mp4', 'video/mp4', 'V1'),
  attachment('photo.png', 'image/png', 'I1'),
  attachment('old.avi', 'video/x-msvideo', 'A1'),
]);
vi.mock('../lib/transport/shared', () => ({ sharedApi: { list: () => list() } }));

const { default: Markdown } = await import('./Markdown.svelte');

const BODY = '![[attachments/clip.mp4]] ![[attachments/photo.png]] ![[attachments/old.avi]]';

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
beforeEach(() => {
  target = document.createElement('div');
  document.body.appendChild(target);
  vi.spyOn(client, 'timeline').mockReturnValue({ messages: [{ id: 'm1', body: BODY, attachments: [] } as unknown as Message] } as ReturnType<typeof client.timeline>);
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target?.remove();
  target = undefined;
  ui.lightbox = null;
  ui.lightboxGallery = null;
  vi.restoreAllMocks();
});

async function render(links: Inline[]): Promise<HTMLElement> {
  const tree: Block[] = [{ type: 'paragraph', lines: [links] }];
  instance = mount(Markdown, { target: target!, props: { body: '', markdown: tree } });
  flushSync();
  await vi.waitFor(() => {
    if (sharedIndex.file('attachments/clip.mp4').kind !== 'found') throw new Error('not loaded');
  });
  await tick();
  flushSync();
  return target!;
}

const link = (name: string, embed: boolean, alias: string | null = null): Inline => ({ type: 'fileLink', path: name, alias, embed });

function click(el: Element): MouseEvent {
  const ev = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  el.dispatchEvent(ev);
  flushSync();
  return ev;
}

describe('本文の動画の添付', () => {
  it('埋め込みは動画のカード（サムネイル・video は作らない）。押すと拡大表示で、前後は画像と動画', async () => {
    const el = await render([link('clip.mp4', true)]);
    expect(el.querySelector('video, img')).toBeNull();
    const card = el.querySelector<HTMLAnchorElement>('a.file-link-card')!;
    expect(card.textContent).toContain('clip.mp4');
    const ev = click(card);
    expect(ev.defaultPrevented).toBe(true);
    expect(ui.lightbox).toMatchObject({ kind: 'video', alt: 'clip.mp4' });
    expect(ui.lightbox!.src).toContain('/api/files/V1');
    expect(ui.lightbox!.downloadUrl).toBe(ui.lightbox!.src);

    // 前後の一覧: 動画の次は画像。再生できない形式（AVI）は入らない
    const items = ui.lightboxGallery!();
    expect(items.map((i) => i.alt)).toEqual(['clip.mp4', 'photo.png']);
    const next = adjacentItem(items, ui.lightbox!.src, 1)!;
    expect(next.src).toContain('/api/files/I1');
    expect(adjacentItem(items, next.src, -1)!.kind).toBe('video');
  });

  it('リンクは、画像と同じく拡大表示（プラグインの「開く」の口には渡さない）。名前はファイル名', async () => {
    const opener = vi.fn();
    const off = setLinkOpener(opener);
    const el = await render([link('clip.mp4', false, '様子')]);
    const button = el.querySelector<HTMLButtonElement>('button.file-link-video')!;
    expect(button.textContent).toBe('様子');
    click(button);
    off();
    expect(opener).not.toHaveBeenCalled();
    expect(ui.lightbox).toMatchObject({ kind: 'video', alt: 'clip.mp4' });
  });

  it('再生できない形式は、これまでどおりのカード（保存）', async () => {
    const el = await render([link('old.avi', true)]);
    const card = el.querySelector<HTMLAnchorElement>('a.file-link-card')!;
    expect(card.querySelector('.lucide-download')).not.toBeNull();
    card.addEventListener('click', (e) => e.preventDefault()); // jsdom ではリンク先へ行かない
    click(card);
    expect(ui.lightbox).toBeNull();
  });
});
