// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import Composer from './Composer.svelte';
import { attachPanel } from '../lib/stores/attachPanel.svelte';

vi.mock('../lib/api', () => ({ uploadFile: vi.fn(), }));

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
  attachPanel.hide();
});

describe('添付パネルを開くと、本文の入力欄はフォーカスを持たない', () => {
  it('開いたとき入力欄から blur され、入力欄は作り直さない', async () => {
    target = document.createElement('div');
    document.body.append(target);
    instance = mount(Composer, { target, props: { placeholder: '' } });
    flushSync();
    await tick();
    // 書式をそのまま表示する入力欄（既定）
    const editor = target.querySelector<HTMLElement>('.message-input-rich');
    expect(editor).not.toBeNull();
    editor!.focus();
    expect(document.activeElement).toBe(editor);
    attachPanel.show();
    flushSync();
    await tick();
    expect(document.activeElement).not.toBe(editor);
    expect(target.querySelector('.message-input-rich')).toBe(editor);
  });
});
