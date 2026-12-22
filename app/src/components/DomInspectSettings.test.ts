// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import DomInspectSettings from './DomInspectSettings.svelte';

const h = vi.hoisted(() => ({
  tauri: true,
  android: false,
  status: vi.fn(async () => ({ enabled: false, envEnabled: false })),
  set: vi.fn(async (enabled: boolean) => ({ enabled, envEnabled: false })),
  toast: vi.fn(),
}));
vi.mock('../lib/domInspectBridge', () => ({
  isDesktopDomInspectSupported: () => h.tauri && !h.android,
  getDomInspectStatus: h.status,
  setDomInspectEnabled: h.set,
}));
vi.mock('../lib/stores/ui.svelte', () => ({ ui: { toast: h.toast } }));

let instance: ReturnType<typeof mount> | undefined;
beforeEach(() => {
  vi.clearAllMocks();
  h.tauri = true;
  h.android = false;
});
afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  document.body.innerHTML = '';
});
function render() {
  instance = mount(DomInspectSettings, { target: document.body });
  flushSync();
}
const toggle = () => document.querySelector<HTMLButtonElement>('[role="switch"]')!;
async function ready() {
  await vi.waitFor(() => {
    flushSync();
    expect(toggle().disabled).toBe(false);
  });
}

describe('DomInspectSettings', () => {
  it('shows the row with the current state on desktop Tauri', async () => {
    h.status.mockResolvedValueOnce({ enabled: true, envEnabled: true });
    render();
    await ready();
    expect(document.querySelector('.setting-row-name')?.textContent).toBe('CLI からの DOM 取得');
    expect(toggle().getAttribute('aria-checked')).toBe('true');
  });

  it.each([
    ['Android', true, true],
    ['a browser', false, false],
  ])('is hidden on %s', (_name, tauri, android) => {
    h.tauri = tauri;
    h.android = android;
    render();
    expect(document.querySelector('.setting-row')).toBeNull();
    expect(h.status).not.toHaveBeenCalled();
  });

  it('sends the new state', async () => {
    render();
    await ready();
    toggle().click();
    await vi.waitFor(() => expect(h.set).toHaveBeenCalledWith(true));
    await ready();
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(h.toast).not.toHaveBeenCalled();
  });

  it('reverts and reports a failure', async () => {
    h.set.mockRejectedValueOnce('in use');
    render();
    await ready();
    toggle().click();
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.stringContaining('in use'), 'error'));
    await ready();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });
});
