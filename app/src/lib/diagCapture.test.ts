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
let pluginLine = '';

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
  const { installDiag, PLUGIN_CONSOLE_LINE } = await import('./diagCapture');
  pluginLine = PLUGIN_CONSOLE_LINE;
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
    expect(loaded.some((m) => /^\[page\] loaded: .* #\d+$/.test(m))).toBe(true);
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

  it('keeps out what a plugin module hands its console to', async () => {
    // A plugin's module starts with the line, so its console is another one, also as a callback
    pluginCode(`${pluginLine}[text].forEach(console.warn); Promise.reject(text).catch(console.error);`)('callback text of a plugin');
    console.info('[test] after the callbacks');
    await writtenUpTo('[test] after the callbacks');
    expect(h.written.join('\n')).not.toContain('callback text');
    expect(originalWarn).toHaveBeenCalledWith('callback text of a plugin', 0, ['callback text of a plugin']);
  });

  it('keeps what a plugin prints for `disnans dev logs`', async () => {
    const { devLogs } = await import('./devLog');
    pluginCode(`${pluginLine}console.log(text)`)('printed by a plugin');
    console.info('[test] after the print');
    await writtenUpTo('[test] after the print');
    expect(devLogs().entries.map((e) => [e.level, e.text])).toContainEqual(['log', 'printed by a plugin']);
    expect(h.written.join('\n')).not.toContain('printed by a plugin');
  });

  it('records nothing of the parse which `dev eval` tries first', async () => {
    const { devLogs } = await import('./devLog');
    const error = new SyntaxError('Unexpected keyword \'return\'');
    window.dispatchEvent(new ErrorEvent('error', { error, message: error.message, filename: 'tauri://localhost', lineno: 223 }));
    console.info('[test] after the parse');
    await writtenUpTo('[test] after the parse');
    expect(h.written.join('\n')).not.toContain('SyntaxError');
    expect(devLogs().entries.map((e) => e.text).join('\n')).not.toContain('SyntaxError');
  });

  it('writes every change of visibility, each with its number', async () => {
    for (let i = 0; i < 2; i++) document.dispatchEvent(new Event('visibilitychange'));
    console.info('[test] after the visibility');
    await writtenUpTo('[test] after the visibility');
    const lines = h.written.filter((m) => m.startsWith('visibility='));
    expect(lines).toHaveLength(2);
    for (const line of lines) expect(line).toMatch(/^visibility=visible #\d+$/);
    // The count survives a reload of the page
    expect(Number(sessionStorage.getItem('disnans.logSerial'))).toBeGreaterThanOrEqual(2);
  });

  it('writes only the kind of a plugin\'s uncaught error', async () => {
    const inApp = new TypeError('secret of the app');
    // Named by the file only: the error itself was made outside the plugin
    window.dispatchEvent(new ErrorEvent('error', { error: inApp, message: inApp.message, filename: 'disnans-plugin://sample/main.js', lineno: 1, colno: 2 }));
    console.info('[test] after the plugin error');
    await writtenUpTo('[test] after the plugin error');
    expect(h.written).toContain('[error] uncaught: TypeError (plugin:1:2)');
    expect(h.written.join('\n')).not.toContain('secret');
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
