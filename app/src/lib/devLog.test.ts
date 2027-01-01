import { beforeEach, describe, expect, it, vi } from 'vitest';

const env = vi.hoisted(() => ({ desktop: true }));
vi.mock('@3pino/app-kit-web/core/platform', () => ({ isDesktopWindowsOrLinuxTauri: () => env.desktop }));

const load = () => import('./devLog');

beforeEach(() => {
  env.desktop = true;
  vi.resetModules();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('devLog', () => {
  it('keeps the message and the stack of a plugin failure, and logs only its kind', async () => {
    const { pluginFailure, devLogs } = await load();
    const cause = new TypeError('secret text is not a function');
    cause.stack = 'onload@disnans-plugin://dice/main.js:3:5';

    pluginFailure('error', 'dice', 'onload failed', cause);

    const [entry] = devLogs().entries;
    expect(entry).toMatchObject({ level: 'error', source: 'dice' });
    expect(entry!.text).toBe('onload failed: TypeError: secret text is not a function\nonload@disnans-plugin://dice/main.js:3:5');
    expect(vi.mocked(console.error).mock.calls[0]!.join(' ')).not.toContain('disnans-plugin://');
  });

  it('names the plugin of an uncaught error from its stack', async () => {
    const { devLogUncaught, devLogs } = await load();
    devLogUncaught({ stack: 'f@disnans-plugin://sample/main.js:1:2' }, 'blob:tauri://localhost/1');
    devLogUncaught('a thrown string', 'blob:tauri://localhost/1');
    devLogUncaught(new Error('outside'), 'tauri://localhost/assets/index.js');

    expect(devLogs().entries.map((e) => e.source)).toEqual(['sample', 'plugin', 'app']);
  });

  it('keeps a failure of a callback and still throws it', async () => {
    const { traced, devLogs } = await load();
    expect(traced('dice', 'command "roll"', () => 1)).toBe(1);
    expect(() => traced('dice', 'command "roll"', () => { throw new Error('a'); })).toThrow('a');
    await expect(traced('dice', 'command "roll"', () => Promise.reject(new Error('b')))).rejects.toThrow('b');

    expect(devLogs().entries.map((e) => e.text.split('\n')[0])).toEqual([
      'command "roll" failed: Error: a',
      'command "roll" failed: Error: b',
    ]);
  });

  it('keeps the latest entries, and redacts secrets', async () => {
    const { devLog, devLogs } = await load();
    for (let i = 0; i < 201; i++) devLog('log', 'app', [i]);
    devLog('log', 'app', ['https://host/a?token=abc', { n: 1 }]);

    const { entries, dropped } = devLogs();
    expect(dropped).toBe(2);
    expect(entries).toHaveLength(200);
    expect(entries.at(-1)!.text).toBe('https://host/a?token=[REDACTED] {"n":1}');
  });

  it('cuts long lines, and keeps nothing where the developer CLI is not', async () => {
    const { devLog, devLogs } = await load();
    devLog('log', 'app', ['x'.repeat(3000)]);
    expect(devLogs().entries[0]!.text).toBe(`${'x'.repeat(2000)}…`);

    env.desktop = false;
    devLog('error', 'app', ['elsewhere']);
    expect(devLogs().entries).toHaveLength(1);
  });
});
