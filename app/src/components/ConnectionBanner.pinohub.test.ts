// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

// Android: 接続バナーから pinohub を開ける（サーバーへの経路は pinohub なので、たいていそちらが原因）
const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
let android = true;
vi.mock('../lib/platform', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/platform')>()),
  isAndroid: () => android,
}));

const { default: ConnectionBanner } = await import('./ConnectionBanner.svelte');
const { client } = await import('../lib/stores/client.svelte');

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;

function show(): void {
  target = document.createElement('div');
  document.body.appendChild(target);
  instance = mount(ConnectionBanner, { target });
  client.status = 'closed';
  flushSync();
}

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockClear();
  client.status = 'open';
  client.chatDown = false;
});
afterEach(async () => {
  if (instance) await unmount(instance);
  target?.remove();
  instance = undefined;
  client.status = 'open';
  android = true;
  vi.useRealTimers();
});

const pinohubButton = () => [...target!.querySelectorAll('button')].find((b) => b.textContent?.includes('pinohub を開く'));

describe('接続バナーの pinohub を開く', () => {
  it('Android では、切れてすぐの段階から出て、押すと pinohub を開く', async () => {
    show();
    await vi.advanceTimersByTimeAsync(1_600);
    flushSync();
    const button = pinohubButton();
    expect(button).toBeDefined();
    button!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(invoke).toHaveBeenCalledWith('plugin:pinohub|open', undefined);
  });

  it('PC では出さない', async () => {
    android = false;
    show();
    await vi.advanceTimersByTimeAsync(20_000);
    flushSync();
    expect(target!.querySelector('.connection-banner')).not.toBeNull();
    expect(pinohubButton()).toBeUndefined();
  });
});
