// @vitest-environment jsdom
// The bar of format buttons under a message input
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import FormatBar from './FormatBar.svelte';

let instance: ReturnType<typeof mount> | undefined;
let box: HTMLElement | undefined;
afterEach(async () => {
  if (instance) await unmount(instance);
  box?.remove();
  instance = undefined;
  box = undefined;
  vi.useRealTimers();
});

function render(onformat = vi.fn()) {
  vi.useFakeTimers();
  box = document.createElement('div');
  box.innerHTML = '<div class="message-input"><textarea></textarea></div><button>send</button>';
  document.body.append(box);
  instance = mount(FormatBar, { target: box, props: { onformat } });
  flushSync();
  const bar = box.querySelector<HTMLElement>('[role="toolbar"]')!;
  const shown = () => bar.classList.contains('format-bar-shown');
  const wait = () => {
    vi.advanceTimersByTime(200);
    flushSync();
  };
  return { bar, shown, wait, onformat, input: box.querySelector('textarea')!, send: box.querySelector<HTMLButtonElement>(':scope > button')! };
}

describe('FormatBar', () => {
  it('is there while the input is written in, and stays on the other buttons of the box', () => {
    const { shown, wait, input, send } = render();
    expect(shown()).toBe(false);
    input.focus();
    wait();
    expect(shown()).toBe(true);
    send.focus();
    wait();
    expect(shown()).toBe(true);
    send.blur();
    wait();
    expect(shown()).toBe(false);
  });

  it('names each button, and a press leaves the focus in the input', () => {
    const { bar, onformat } = render();
    const buttons = [...bar.querySelectorAll('button')];
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual([
      '太字', '斜体', '取り消し線', '上付き', '下付き', 'コード', '引用', '箇条書き', '番号付きリスト', 'マーカー', 'コードブロック',
    ]);
    // nothing is on: no button says it is
    expect(bar.querySelector('[aria-pressed]')).toBeNull();
    const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    buttons[0].dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    buttons[0].click();
    expect(onformat).toHaveBeenCalledWith('bold');
  });
});
