// @vitest-environment jsdom
// The rich input, used through the same functions as the plain input (Composer and the message editor call them)
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import RichInput from './RichInput.svelte';
import type { Block } from '../lib/markdown';

type Api = {
  getBody(): string;
  getRawBody(): string;
  clear(): void;
  appendText(t: string): void;
  insertAtCaret(t: string): void;
  replaceText(a: string, b: string): boolean;
  includesText(t: string): boolean;
  focus(): void;
  blur(): void;
};

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  target = undefined;
});

async function render(props: Record<string, unknown> = {}): Promise<{ api: Api; dom: HTMLElement }> {
  target = document.createElement('div');
  document.body.append(target);
  instance = mount(RichInput, { target, props: { placeholder: '書く', ...props } });
  flushSync();
  await tick();
  return { api: instance as unknown as Api, dom: target.querySelector<HTMLElement>('.message-input-rich')! };
}

const key = (dom: HTMLElement, init: KeyboardEventInit) => dom.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));

describe('RichInput', () => {
  it('starts from the tree and gives the same body back', async () => {
    const tree: Block[] = [
      { type: 'paragraph', lines: [[{ type: 'bold', children: [{ type: 'text', text: 'a' }] }, { type: 'text', text: ' b' }]] },
      { type: 'list', ordered: false, start: 1, items: [{ lines: [[{ type: 'text', text: 'c' }]], children: [] }] },
    ];
    const { api, dom } = await render({ tree });
    expect(api.getBody()).toBe('**a** b\n- c');
    // The symbols stay in the text; the format is drawn over the inside
    expect(dom.querySelector('.md-bold')?.textContent).toBe('a');
  });

  it('shows the placeholder only while empty', async () => {
    const { api, dom } = await render();
    expect(dom.querySelector('[data-placeholder="書く"]')).not.toBeNull();
    api.appendText('x');
    flushSync();
    expect(dom.querySelector('[data-placeholder]')).toBeNull();
    expect(api.getBody()).toBe('x');
  });

  it('puts attachments in as files, and swaps or removes them', async () => {
    const oninput = vi.fn();
    const { api, dom } = await render({ oninput });
    api.appendText('見て');
    api.insertAtCaret('![[a.png]]');
    expect(api.getBody()).toBe('見て ![[a.png]]');
    expect(dom.querySelector('.composer-file-embed')?.textContent).toBe('a.png');
    expect(api.includesText('![[a.png]]')).toBe(true);
    expect(api.replaceText('![[a.png]]', '![[a (2).png]]')).toBe(true);
    expect(api.getBody()).toBe('見て ![[a (2).png]]');
    api.replaceText('![[a (2).png]]', '');
    expect(api.getBody()).toBe('見て');
    expect(api.replaceText('![[none.png]]', '')).toBe(false);
    expect(oninput).toHaveBeenLastCalledWith('見て ');
  });

  it('sends, adds lines or does nothing on Enter as the settings say', async () => {
    const onsubmit = vi.fn();
    const { api, dom } = await render({ onsubmit });
    api.appendText('a');
    // 既定: Enter は改行、Ctrl+Enter は送信
    key(dom, { key: 'Enter' });
    expect(api.getRawBody()).toBe('a\n');
    expect(onsubmit).not.toHaveBeenCalled();
    key(dom, { key: 'Enter', ctrlKey: true });
    expect(onsubmit).toHaveBeenCalledTimes(1);
  });

  it('asks for the last message on ArrowUp only when empty, and cancels on Escape', async () => {
    const onarrowupempty = vi.fn();
    const oncancel = vi.fn();
    const { api, dom } = await render({ onarrowupempty, oncancel });
    key(dom, { key: 'ArrowUp' });
    expect(onarrowupempty).toHaveBeenCalledTimes(1);
    api.appendText('x');
    key(dom, { key: 'ArrowUp' });
    expect(onarrowupempty).toHaveBeenCalledTimes(1);
    key(dom, { key: 'Escape' });
    expect(oncancel).toHaveBeenCalledTimes(1);
  });

  it('gives what is typed as it is, symbols included', async () => {
    const { api } = await render({ commands: true });
    api.appendText('/remind 1h *x*');
    expect(api.getBody()).toBe('/remind 1h *x*');
    api.clear();
    api.appendText('a *b* **c**');
    expect(api.getBody()).toBe('a *b* **c**');
  });
});
