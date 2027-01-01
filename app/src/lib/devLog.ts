/**
 * What `disnans dev logs` shows: the warnings and errors of this run, and what plugins print. Held in memory only, for
 * the developer of this device. Unlike the diagnostic log (diagCapture.ts), which can be sent to the server, it keeps
 * messages as they are.
 */
import { redactText } from './devDom';
import { errorForLog, PLUGIN_URL } from './logSafe';

export type DevLogLevel = 'log' | 'warn' | 'error';
export type DevLogEntry = { time: string; level: DevLogLevel; source: string; text: string };

// The whole list has to fit in one `dev eval` result (MAX_OUTPUT_CHARS in dev_eval.rs)
const MAX_ENTRIES = 200;
const MAX_TEXT = 2000;

const entries: DevLogEntry[] = [];
let dropped = 0;

function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) {
    const head = `${value.name}: ${value.message}`;
    const stack = value.stack ?? '';
    // Some engines start the stack with the message, some do not
    return stack.startsWith(head) ? stack : stack ? `${head}\n${stack}` : head;
  }
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/** The plugin whose module is the first one in [stack], else null */
export function pluginOf(stack: string | undefined): string | null {
  return /disnans-plugin:\/\/([a-z0-9-]+)\//.exec(stack ?? '')?.[1] ?? null;
}

/** [source] is a plugin's id, `plugin` for one which cannot be told, or `app` */
export function devLog(level: DevLogLevel, source: string, args: unknown[]): void {
  try {
    const text = args.map(describe).join(' ');
    entries.push({
      time: new Date().toTimeString().slice(0, 8),
      level,
      source,
      text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    });
    if (entries.length > MAX_ENTRIES) {
      entries.shift();
      dropped++;
    }
  } catch {
    // Keeping a log must not break what is logged
  }
}

/** A failure of plugin code, or of loading it. The diagnostic log gets only the kind of [cause]: plugin code can quote anything */
export function pluginFailure(level: 'warn' | 'error', id: string, text: string, cause?: unknown): void {
  devLog(level, id, cause === undefined ? [text] : [`${text}:`, cause]);
  console[level](`[plugin:${id}] ${text}`, ...(cause === undefined ? [] : [errorForLog(cause)]));
}

/** An error nothing caught, from the page's `error` and `unhandledrejection` events */
export function devLogUncaught(cause: unknown, file = ''): void {
  const stack = (cause as { stack?: string } | null | undefined)?.stack;
  const fromPlugin = PLUGIN_URL.test(file) || PLUGIN_URL.test(stack ?? '');
  devLog('error', pluginOf(stack) ?? pluginOf(file) ?? (fromPlugin ? 'plugin' : 'app'), ['uncaught:', cause]);
}

/** Runs a plugin's callback whose failure the app shows only for a moment, and keeps the failure */
export function traced<R>(id: string, what: string, run: () => R): R {
  const keep = (e: unknown) => devLog('error', id, [`${what} failed:`, e]);
  try {
    const result = run();
    if (!(result instanceof Promise)) return result;
    return result.catch((e: unknown) => {
      keep(e);
      throw e;
    }) as R;
  } catch (e) {
    keep(e);
    throw e;
  }
}

/** [dropped] counts the older entries which were not kept */
export function devLogs(): { entries: DevLogEntry[]; dropped: number } {
  return { entries: entries.map((entry) => ({ ...entry, text: redactText(entry.text) })), dropped };
}

/** `disnans dev logs` reads it by this name (crates/cli/src/dev.rs) */
export function exposeDevLogs(): void {
  (window as unknown as { __3PINO_DEV_LOGS__?: typeof devLogs }).__3PINO_DEV_LOGS__ = devLogs;
}
