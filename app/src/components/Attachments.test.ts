// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Attachments from './Attachments.svelte';
import type { Attachment } from '../lib/protocol/Attachment';
import { ui } from '../lib/stores/ui.svelte';

// 本文に埋め込まれた添付は、別枠に出さない（本文の中で出す）。本文に無い添付だけ別枠に出す
let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
  ui.lightbox = null;
  ui.lightboxGallery = null;
});

const att = (id: string, name: string, mime: string, over: Partial<Attachment> = {}): Attachment => ({
  id,
  file_name: name,
  mime,
  size: 10,
  width: mime.startsWith('image/') ? 10 : null,
  height: mime.startsWith('image/') ? 10 : null,
  has_thumb: false,
  deleted: false,
  ...over,
});

function render(attachments: Attachment[], body: string): HTMLElement {
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(Attachments, { target, props: { attachments, body } });
  flushSync();
  return target;
}

describe('添付の別枠', () => {
  it('本文に埋め込まれている添付は、別枠に出さない', () => {
    const el = render([att('1', 'a.png', 'image/png'), att('2', 'doc.pdf', 'application/pdf')], '![[attachments/a.png]] ![[attachments/doc.pdf]]');
    expect(el.querySelector('.attachment-image')).toBeNull();
    expect(el.querySelector('.attachment-file')).toBeNull();
  });

  it('本文に無い添付（送信の途中など）は別枠に出す。本文にあるものは出さない', () => {
    const el = render([att('1', 'a.png', 'image/png'), att('2', 'doc.pdf', 'application/pdf')], '![[attachments/a.png]]');
    expect(el.querySelectorAll('.attachment-image')).toHaveLength(0);
    expect(el.querySelectorAll('.attachment-file')).toHaveLength(1);
    expect(el.textContent).toContain('doc.pdf');
  });

  it('mime が octet-stream のままの AVIF も、画像として出す（ファイルの chip にしない）', () => {
    const el = render([att('1', 'photo.avif', 'application/octet-stream'), att('2', 'data.bin', 'application/octet-stream')], '');
    const images = el.querySelectorAll('.attachment-image img');
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute('src')).toContain('/api/files/1');
    expect(el.querySelectorAll('.attachment-file')).toHaveLength(1);
    expect(el.textContent).toContain('data.bin');
  });

  it('削除された添付も、本文に残っていれば別枠に出さない（本文の中で「削除されたファイル」と出す）', () => {
    const el = render([att('1', 'old.pdf', 'application/pdf', { deleted: true })], '![[attachments/old.pdf]]');
    expect(el.querySelector('.attachment-file-deleted')).toBeNull();
  });

  it('文字のファイルを押すと、拡大表示で開く（保存ではない）。他のファイルはこれまでどおり', () => {
    const el = render([att('1', 'script.ahk', 'application/octet-stream'), att('2', 'data.zip', 'application/zip')], '');
    const [text, zip] = [...el.querySelectorAll<HTMLAnchorElement>('.attachment-file')];
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    text.dispatchEvent(ev);
    flushSync();
    expect(ev.defaultPrevented).toBe(true);
    expect(ui.lightbox).toMatchObject({ alt: 'script.ahk', kind: 'text' });
    expect(ui.lightbox?.src).toContain('/api/files/1');
    ui.lightbox = null;
    zip.addEventListener('click', (e) => e.preventDefault()); // do not follow the link in jsdom
    zip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    flushSync();
    expect(ui.lightbox).toBeNull();
  });

  it('動画は、画像と同じ列の動画の枠。押すと拡大表示で再生する。再生できない形式はこれまでどおり', () => {
    const el = render([att('1', 'clip.mp4', 'video/mp4'), att('2', 'old.avi', 'video/x-msvideo'), att('3', 'a.png', 'image/png')], '');
    const clip = el.querySelector<HTMLAnchorElement>('.attachment-images-row .video-card')!;
    const avi = el.querySelector<HTMLAnchorElement>('.attachment-file')!;
    expect(el.querySelector('video')).toBeNull();
    expect(el.querySelectorAll('.attachment-file')).toHaveLength(1);
    // 画像と並ぶときは、1 枚の大きさにしない
    expect(el.querySelector('.attachment-image-single')).toBeNull();
    expect(avi.querySelector('.lucide-download')).not.toBeNull();
    const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
    clip.dispatchEvent(ev);
    flushSync();
    expect(ev.defaultPrevented).toBe(true);
    expect(ui.lightbox).toMatchObject({ alt: 'clip.mp4', kind: 'video' });
    expect(ui.lightbox?.src).toContain('/api/files/1');
    expect(ui.lightboxGallery).not.toBeNull();
    ui.lightbox = null;
    avi.addEventListener('click', (e) => e.preventDefault()); // do not follow the link in jsdom
    avi.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    flushSync();
    expect(ui.lightbox).toBeNull();
  });

  it('本文の中でも、別枠でも、添付に「…」（名前の変更・削除）は付けない。操作はエクスプローラーで行う', () => {
    const el = render([att('1', 'a.png', 'image/png'), att('2', 'doc.pdf', 'application/pdf')], '');
    expect(el.querySelector('.explorer-entry-menu-button')).toBeNull();
    expect(el.querySelectorAll('button').length).toBe(1);
  });
});
