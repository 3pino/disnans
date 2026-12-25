// The WebView's part of the diagnostic log. The shared `tauri-plugin-diag` writes these lines to
// `app.log` in `~/.3pino-works/disnans/logs/` (the notification and call services write `native.log`
// beside it), and the 診断ログ screen shows, saves and sends them. Recorded: console.info / warn /
// error, page events and uncaught errors. Reports can be sent to the server: log IDs, states and
// codes, never message text, attachment names or people's names (errors go through `logSafe.ts`).

import { installDiagCapture } from '@3pino/app-kit-web/diag';
import { setItem } from '@3pino/app-kit-web/core/storage';
import { errorForLog } from './logSafe';
import { userAgentForLog } from './platform';

/** Plugins run in this WebView as modules imported from a Blob URL (`plugins/host.svelte.ts`) */
const PLUGIN_URL = /disnans-plugin:\/\/|blob:/;

/** Lines that earlier versions kept here: they can hold message text, so they never reach a report */
const OLD_LINES_KEY = 'disnans.diagLog';

let installed = false;

/** Call once, before anything else, so that errors during startup are recorded too */
export function installDiag(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  setItem(OLD_LINES_KEY, null);

  const levels = ['info', 'warn', 'error'] as const;
  const originals = levels.map((level) => [level, console[level]] as const);
  installDiagCapture({
    captureErrors: false,
    // A logged error that came from a plugin carries its source in the stack lines
    filter: (entry) => (entry.message.includes('disnans-plugin://') ? null : entry),
  });
  // Plugin code prints what it likes, message text too: its console output stays out of the log
  for (const [level, original] of originals) {
    const captured = console[level];
    console[level] = (...args: unknown[]) => {
      // The stack lines are "at f (url:line:column)" or "f@url:line:column": [0] is here, [1] the caller
      const caller = (new Error().stack ?? '').split('\n').filter((line) => /:\d+:\d+\)?\s*$/.test(line))[1];
      if (caller && PLUGIN_URL.test(caller)) original.apply(console, args);
      else captured(...args);
    };
  }

  window.addEventListener('error', (e) => {
    const plugin = PLUGIN_URL.test(e.filename) || fromPlugin(e.error);
    // e.message repeats a thrown string, so only the error object is described
    const where = plugin ? 'plugin' : e.filename;
    console.error(`[error] uncaught: ${plugin ? errorName(e.error) : errorForLog(e.error)} (${where}:${e.lineno}:${e.colno})`);
  });
  window.addEventListener('unhandledrejection', (e) => {
    const plugin = fromPlugin(e.reason);
    console.error(`[error] unhandled rejection: ${plugin ? `${errorName(e.reason)} (plugin)` : errorForLog(e.reason)}`);
  });

  console.info(`[page] loaded: ${userAgentForLog()}`);
}

function fromPlugin(e: unknown): boolean {
  const stack = (e as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === 'string' && PLUGIN_URL.test(stack);
}

/** A plugin's error: its kind only */
function errorName(e: unknown): string {
  return errorForLog(e).split(/[ :]/, 1)[0];
}
