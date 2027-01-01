// The WebView's part of the diagnostic log. The shared `tauri-plugin-diag` writes these lines to
// `app.log` in `~/.3pino-works/disnans/app/logs/`. Recorded: console.info / warn / error, page events
// and uncaught errors. Reports can be sent to the server: log IDs, states and codes, never message
// text, attachment names or people's names (errors go through `logSafe.ts`).

import { installDiagCapture } from '@3pino/app-kit-web/diag';
import { setItem } from '@3pino/app-kit-web/core/storage';
import { devLog, devLogUncaught, exposeDevLogs, pluginOf } from './devLog';
import { errorForLog, errorKind, fromPlugin, numbered, PLUGIN_URL } from './logSafe';
import { isDesktopWindowsOrLinuxTauri, userAgentForLog } from './platform';

/** Lines that earlier versions kept here: they can hold message text, so they never reach a report */
const OLD_LINES_KEY = 'disnans.diagLog';

/** The console that plugin modules get (`PLUGIN_CONSOLE_LINE`) */
const PLUGIN_CONSOLE = 'disnans:plugin-console';

/**
 * The first line of a plugin's module: its `console` shows in the developer tools and is not
 * recorded, however the plugin calls it. Plugins print message text too.
 */
export const PLUGIN_CONSOLE_LINE = `const console = globalThis[Symbol.for('${PLUGIN_CONSOLE}')] ?? globalThis.console;`;

let installed = false;

/** The file of a script which has no path of its own: one which the app was handed to evaluate */
const NO_FILE = /^[a-z]+:\/\/[^/]+\/?$/;

/** Call once, before anything else, so that errors during startup are recorded too */
export function installDiag(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  setItem(OLD_LINES_KEY, null);
  exposeDevLogs();

  const levels = ['info', 'warn', 'error'] as const;
  const originals = levels.map((level) => [level, console[level]] as const);
  // What a plugin prints is kept for `disnans dev logs` only
  const pluginConsole = Object.create(console) as Console;
  for (const level of ['log', 'debug', 'info', 'warn', 'error'] as const) {
    const original = console[level].bind(console);
    pluginConsole[level] = (...args: unknown[]) => {
      devLog(level === 'warn' || level === 'error' ? level : 'log', pluginOf(new Error().stack) ?? 'plugin', args);
      original(...args);
    };
  }
  (globalThis as unknown as Record<symbol, Console>)[Symbol.for(PLUGIN_CONSOLE)] = pluginConsole;
  installDiagCapture({
    captureErrors: false,
    filter: (entry) => {
      // A logged error that came from a plugin carries its source in the stack lines
      if (entry.message.includes('disnans-plugin://')) return null;
      // Visibility, online and the like are the same text each time
      return entry.scope === 'lifecycle' ? { ...entry, message: numbered(entry.message) } : entry;
    },
  });
  // Plugin code can reach the page's console too (`window.console`): what it calls is left out
  for (const [level, original] of originals) {
    const captured = console[level];
    console[level] = (...args: unknown[]) => {
      // The stack lines are "at f (url:line:column)" or "f@url:line:column": [0] is here, [1] the caller
      const caller = (new Error().stack ?? '').split('\n').filter((line) => /:\d+:\d+\)?\s*$/.test(line))[1];
      if (caller && PLUGIN_URL.test(caller)) {
        devLog(level === 'info' ? 'log' : level, pluginOf(caller) ?? 'plugin', args);
        original.apply(console, args);
        return;
      }
      // Lines with these heads report a failure which devLog.ts has already kept, in full
      const kept = typeof args[0] === 'string' && /^\[(plugin:|error\] )/.test(args[0]);
      if (level !== 'info' && !kept) devLog(level, 'app', args);
      captured(...args);
    };
  }

  window.addEventListener('error', (e) => {
    // `disnans dev eval` (desktops only) parses its code as an expression first (dev_eval.rs), and
    // WebKit reports a failure of that as an error of the page
    if (e.error instanceof SyntaxError && NO_FILE.test(e.filename) && isDesktopWindowsOrLinuxTauri()) return;
    const plugin = PLUGIN_URL.test(e.filename) || fromPlugin(e.error);
    devLogUncaught(e.error ?? e.message, e.filename);
    // e.message repeats a thrown string, so only the error object is described
    const where = plugin ? 'plugin' : e.filename;
    console.error(`[error] uncaught: ${plugin ? errorKind(e.error) : errorForLog(e.error)} (${where}:${e.lineno}:${e.colno})`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const plugin = fromPlugin(e.reason);
    devLogUncaught(e.reason);
    console.error(`[error] unhandled rejection: ${plugin ? `${errorKind(e.reason)} (plugin)` : errorForLog(e.reason)}`);
  });

  console.info(numbered(`[page] loaded: ${userAgentForLog()}`));
}
