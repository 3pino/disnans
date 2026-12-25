import { describe, expect, it, vi } from 'vitest';
import { CONFIG_CHANGED_EVENT, CONFIG_ERROR_EVENT, type ConfigEventSource } from '@3pino/app-kit-web/core/configFile';
import { watchSettingsFile, type SettingsStatus } from './settingsFile';

const PATH = '/home/u/.3pino-works/disnans/settings.jsonc';

function events() {
  const handlers = new Map<string, (payload: unknown) => void>();
  const source: ConfigEventSource = {
    listen: async <P>(event: string, handler: (payload: P) => void) => {
      handlers.set(event, handler as (payload: unknown) => void);
      return () => handlers.delete(event);
    },
  };
  return { source, emit: (event: string, payload: unknown) => handlers.get(event)?.(payload), size: () => handlers.size };
}

describe('settings.jsonc の手編集', () => {
  it('変わったら接続先を読み直し、壊れていれば理由を知らせる', async () => {
    const e = events();
    let status: SettingsStatus = { path: PATH, error: null, notice: null };
    const handlers = { changed: vi.fn(), broken: vi.fn() };
    const stop = await watchSettingsFile(handlers, { status: async () => status, events: e.source });
    expect(handlers.broken).not.toHaveBeenCalled();

    e.emit(CONFIG_CHANGED_EVENT, { path: PATH, value: {}, revision: 1 });
    await vi.waitFor(() => expect(handlers.changed).toHaveBeenCalledTimes(1));

    status = { ...status, error: 'line 2' };
    e.emit(CONFIG_ERROR_EVENT, { path: PATH, message: 'line 2' });
    await vi.waitFor(() => expect(handlers.broken).toHaveBeenCalledWith('line 2'));
    expect(handlers.changed).toHaveBeenCalledTimes(1);

    stop();
    expect(e.size()).toBe(0);
  });

  it('起動のときに壊れていれば知らせ、ファイルが無い環境では監視しない', async () => {
    const e = events();
    const handlers = { changed: vi.fn(), broken: vi.fn() };
    await watchSettingsFile(handlers, { status: async () => ({ path: null, error: 'bad', notice: null }), events: e.source });
    expect(handlers.broken).toHaveBeenCalledWith('bad');
    expect(e.size()).toBe(0);
  });
});
