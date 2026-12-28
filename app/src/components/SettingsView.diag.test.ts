// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import SettingsView from './SettingsView.svelte';
import { updater } from '../lib/stores/updater.svelte';
import { ui } from '../lib/stores/ui.svelte';

const h = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@3pino/app-kit-web/core/nativeInvoke', () => ({ invokeNative: h.invoke }));

let instance: ReturnType<typeof mount> | undefined;
let target: HTMLElement | undefined;

afterEach(async () => {
  if (instance) await unmount(instance);
  instance = undefined;
  target?.remove();
  ui.closeSettingsSub();
});

describe('診断ログ', () => {
  it('opens from アプリについて and shows the report that will be sent', async () => {
    h.invoke.mockImplementation(async (_plugin: string, cmd: string) => {
      if (cmd === 'diag_build') return { reportId: 1, filename: 'disnans.txt', bytes: 12, truncated: false, createdAt: '', text: 'report text' };
      if (cmd === 'diag_server_status') return { configured: true, supported: true, offline: false };
      if (cmd === 'diag_progress') return { active: false, percent: null, label: '' };
      return undefined;
    });
    target = document.createElement('div');
    document.body.appendChild(target);
    instance = mount(SettingsView, { target, props: { updater } });
    flushSync();
    const about = [...target.querySelectorAll('section')].find((s) => s.textContent?.includes('アプリについて'));
    const row = about?.querySelector<HTMLElement>('.diag-row');
    expect(row?.textContent).toContain('診断ログ');
    row!.click();
    flushSync();
    expect(ui.settingsSub).toBe('diag');
    // The report is built when asked for
    [...target.querySelectorAll('button')].find((b) => b.textContent?.trim() === '作成')!.click();
    await vi.waitFor(() => expect(target!.querySelector('.diag-preview')?.textContent).toBe('report text'));
    expect(target.querySelector('.diag-send')?.textContent).toContain('サーバーに送信');
    const context = h.invoke.mock.calls.find(([, cmd]) => cmd === 'diag_set_context')?.[2] as { entries: { key: string }[] };
    expect(context.entries.map((e) => e.key)).toContain('チャットの接続');
  });
});
