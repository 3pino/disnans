import { describe, expect, it } from 'vitest';
import { createDesktopSharedStorage, supportsDesktopStoragePlatform } from './desktopStorage';
import type { LegacyStoragePort } from './sharedStorage';

function memoryLegacy(seed: Record<string, string> = {}): LegacyStoragePort {
  const values = new Map(Object.entries(seed));
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => {
      if (value === null) values.delete(key);
      else values.set(key, value);
    },
  };
}

describe('desktop storage IPC adapter', () => {
  it('enables only Windows/Linux desktop user agents', () => {
    expect(supportsDesktopStoragePlatform('Mozilla Windows NT 10.0', 'Win32')).toBe(true);
    expect(supportsDesktopStoragePlatform('Mozilla X11 Linux x86_64', 'Linux x86_64')).toBe(true);
    expect(supportsDesktopStoragePlatform('Mozilla OtherOS', 'Other')).toBe(false);
    expect(supportsDesktopStoragePlatform('Mozilla Linux Android 14', 'Linux armv8l')).toBe(false);
    expect(supportsDesktopStoragePlatform('Mozilla Chrome browser', '')).toBe(false);
  });
  it('maps read states and sends a locked missing-only import request', async () => {
    const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
    let imported = false;
    const call = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      calls.push({ command, args });
      if (command === 'client_storage_read') return (imported ? { state: 'value', value: 'old' } : { state: 'missing' }) as T;
      if (command === 'client_storage_import') {
        imported = true;
        return { state: 'value', value: 'old' } as T;
      }
      throw new Error(`unexpected IPC: ${command}`);
    };
    const storage = createDesktopSharedStorage(call, memoryLegacy({ 'disnans.draft.u1.main': 'old' }));

    expect(await storage.getDraft('https://chat.example', 'u1', 'main')).toBe('old');
    const key = { kind: 'draft', serverUrl: 'https://chat.example', userId: 'u1', place: 'main' };
    expect(calls.find((c) => c.command === 'client_storage_import')?.args).toEqual({ args: { key, value: 'old' } });
    // The server address is read only
    expect(calls.filter((c) => JSON.stringify(c.args).includes('"server"')).map((c) => c.command)).toEqual(['client_storage_read']);
  });

  it('preserves missing, string value, and explicit tombstone response states', async () => {
    let state: unknown = { state: 'missing' };
    const call = async <T>(): Promise<T> => state as T;
    const storage = createDesktopSharedStorage(call, memoryLegacy());
    const read = () => storage.getDraft('https://chat.example', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'main');

    expect(await read()).toBeNull();
    state = { state: 'value', value: 'draft' };
    expect(await read()).toBe('draft');
    state = { state: 'cleared' };
    expect(await read()).toBeNull();
  });

  it('serializes null write as JSON null and rejects IPC errors', async () => {
    const sent: unknown[] = [];
    let failWrite = false;
    const call = async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      sent.push({ command, args });
      if (command === 'client_storage_write' && failWrite) throw new Error('IPC unavailable');
      if (command === 'client_storage_write') return { state: 'cleared' } as T;
      if (command === 'client_storage_read') return { state: 'cleared' } as T;
      throw new Error('IPC unavailable');
    };
    const storage = createDesktopSharedStorage(call, memoryLegacy());

    await storage.setDraft('https://chat.example', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'main', null);
    expect(sent[0]).toEqual({
      command: 'client_storage_write',
      args: {
        args: {
          key: { kind: 'draft', serverUrl: 'https://chat.example', userId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', place: 'main' },
          value: null,
        },
      },
    });
    failWrite = true;
    // With a failed write, the value stays in the WebView
    expect(await storage.setDraft('https://chat.example', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'main', 'body')).toEqual({ status: 'legacy-fallback' });
  });
});
