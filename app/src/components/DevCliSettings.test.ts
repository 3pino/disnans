// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import DevCliSettings from './DevCliSettings.svelte';
import { devCli } from '../lib/stores/devCli.svelte';

const h = vi.hoisted(() => ({
  supported: true,
  set: vi.fn(async (enabled: boolean) => ({ enabled, envEnabled: false, mobile: false })),
  toast: vi.fn(),
}));
vi.mock('../lib/devCliBridge', () => ({ isDevCliSupported: () => h.supported, setDevCliEnabled: h.set }));
vi.mock('../lib/stores/ui.svelte', () => ({ ui: { toast: h.toast } }));

let instance: ReturnType<typeof mount> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  h.supported = true;
  devCli.enabled = false;
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  document.body.innerHTML = '';
});
function render() {
  instance = mount(DevCliSettings, { target: document.body });
  flushSync();
}
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
const checked = () => toggle().getAttribute('aria-checked');
async function settled() {
  await vi.waitFor(() => {
    flushSync();
    expect(toggle().disabled).toBe(false);
  });
}

describe('DevCliSettings', () => {
  it('shows the switch with its warning', () => {
    render();
    expect(document.querySelector('.setting-row-name')?.textContent).toBe('開発者 CLI');
    const description = document.querySelector('.setting-row-description')!.textContent!;
    expect(description).toContain('自由に操作し、内容を読めます');
    expect(description).not.toContain('読み取り専用');
    expect(description).not.toContain('だけ');
    expect(checked()).toBe('false');
  });

  it('is hidden outside desktop Tauri', () => {
    h.supported = false;
    render();
    expect(document.querySelector('.setting-row')).toBeNull();
  });

  it('turns on and follows changes made elsewhere', async () => {
    render();
    toggle().click();
    await vi.waitFor(() => expect(h.set).toHaveBeenCalledWith(true));
    await settled();
    expect(checked()).toBe('true');
    devCli.enabled = false;
    flushSync();
    expect(checked()).toBe('false');
  });

  it('stays off when the native confirmation is cancelled', async () => {
    h.set.mockResolvedValueOnce({ enabled: false, envEnabled: false, mobile: false });
    render();
    toggle().click();
    await settled();
    expect(checked()).toBe('false');
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('reports a failure and keeps the state', async () => {
    h.set.mockRejectedValueOnce('in use');
    render();
    toggle().click();
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('in use'), 'error'));
    await settled();
    expect(checked()).toBe('false');
  });
});
