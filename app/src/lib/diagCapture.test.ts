// @vitest-environment jsdom
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  /** Messages handed to tauri-plugin-diag */
  written: [] as string[],
}));
vi.mock('@3pino/app-kit-web/core/nativeInvoke', () => ({
  invokeNative: async (plugin: string, cmd: string, args?: { entries: { message: string }[] }) => {
    if (plugin === 'diag' && cmd === 'diag_write_batch') h.written.push(...args!.entries.map((e) => e.message));
  },
}));

/** Code as a plugin runs it: a script with the plugin's source URL */
function pluginCode(body: string): (text: string) => void {
  return new Function('text', `${body}\n//# sourceURL=disnans-plugin://sample/main.js`) as (text: string) => void;
}

const originalWarn = vi.fn();
let loaded: string[] = [];

/** Lines are written after a short delay: waits for [message], logged after what a test checks */
async function writtenUpTo(message: string): Promise<void> {
  await vi.waitFor(() => expect(h.written).toContain(message), { timeout: 3000 });
}

beforeAll(async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  localStorage.setItem('disnans.diagLog', '01-01 00:00:00.000 I old line with message text');
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(originalWarn);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const { installDiag } = await import('./diagCapture');
  installDiag();
  console.info('[test] installed');
  await writtenUpTo('[test] installed');
  loaded = [...h.written];
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe('installDiag', () => {
  it('records console lines and removes the lines earlier versions kept', () => {
    expect(loaded.some((m) => m.startsWith('[page] loaded: '))).toBe(true);
    expect(localStorage.getItem('disnans.diagLog')).toBeNull();
    expect(loaded.join('\n')).not.toContain('old line');
  });

  it('keeps what plugin code prints out of the log', async () => {
    pluginCode('console.warn(text); [text].forEach((t) => console.error(t));')('message text from a plugin');
    console.error('[plugin] failed at disnans-plugin://sample/main.js:1:2');
    console.info('[test] after the plugin');
    await writtenUpTo('[test] after the plugin');
    expect(h.written.join('\n')).not.toContain('message text from a plugin');
    expect(h.written.join('\n')).not.toContain('disnans-plugin://');
    // The console itself still shows them
    expect(originalWarn).toHaveBeenCalledWith('message text from a plugin');
  });

  it('records uncaught errors without the text they can quote', async () => {
    window.dispatchEvent(
      new ErrorEvent('error', { error: new Error('secret draft'), message: 'secret draft', filename: 'http://tauri.localhost/assets/app.js', lineno: 3, colno: 4 }),
    );
    window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: 'secret reason' }));
    try {
      pluginCode('throw new TypeError(text)')('secret plugin text');
    } catch (error) {
      window.dispatchEvent(Object.assign(new Event('unhandledrejection'), { reason: error }));
    }
    console.info('[test] after the errors');
    await writtenUpTo('[test] after the errors');
    expect(h.written).toContain('[error] uncaught: Error (http://tauri.localhost/assets/app.js:3:4)');
    expect(h.written).toContain('[error] unhandled rejection: string');
    expect(h.written).toContain('[error] unhandled rejection: TypeError (plugin)');
    expect(h.written.join('\n')).not.toContain('secret');
  });
});
