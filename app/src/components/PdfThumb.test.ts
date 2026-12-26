// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { applyServerUrl, fileUrl, sharedFileUrl } from '../lib/config';

// 画面で PDF を描く部品（pdf.js を引き込む）は、この試験では使わない。「自分で描く」側に回ったことだけ見る
vi.mock('@3pino/viewer-kit-web/viewers/PdfThumb.svelte', async () => {
  const stub = await import('./PdfThumb.stub.svelte');
  return { default: stub.default };
});

const { default: PdfThumb } = await import('./PdfThumb.svelte');

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
beforeEach(() => applyServerUrl('http://100.83.29.24:8100/disnans'));
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
  localStorage.clear();
  applyServerUrl(null);
});

function render(url: string): HTMLElement {
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(PdfThumb, { target, props: { url, key: 'k' } });
  flushSync();
  return target;
}

describe('PDF のサムネイル（サーバーのものを先に使う）', () => {
  it('添付は、サーバーのサムネイルを読む。読めるまでは、ファイルの絵', () => {
    const el = render(fileUrl('abc'));
    const img = el.querySelector('img');
    expect(img?.getAttribute('src')).toBe('http://100.83.29.24:8100/disnans/api/files/abc/thumb');
    expect(img?.classList.contains('pending')).toBe(true);
    expect(el.querySelector('svg')).not.toBeNull();
    expect(el.querySelector('[data-fallback]')).toBeNull();

    img!.dispatchEvent(new Event('load'));
    flushSync();
    expect(el.querySelector('img')?.classList.contains('pending')).toBe(false);
    expect(el.querySelector('svg')).toBeNull();
  });

  it('共有フォルダのファイルは ?thumb=1', () => {
    const el = render(sharedFileUrl('docs/a.pdf'));
    expect(el.querySelector('img')?.getAttribute('src')).toBe('http://100.83.29.24:8100/disnans/api/shared/docs/a.pdf?thumb=1');
  });

  it('サーバーのサムネイルが読めなければ、この画面で描く側に回る', () => {
    const el = render(fileUrl('abc'));
    el.querySelector('img')!.dispatchEvent(new Event('error'));
    flushSync();
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[data-fallback]')?.getAttribute('data-url')).toBe(fileUrl('abc'));
  });

  it('このサーバーのファイルでない URL は、最初から自分で描く', () => {
    const el = render('http://example.com/a.pdf');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[data-fallback]')).not.toBeNull();
  });
});
