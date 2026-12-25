// What the diagnostic log's lines hold: errors, addresses and changes of state. Reports can be sent to
// the server, and error messages can quote data: server errors name attachments, parser errors quote
// their input, Tauri commands quote their arguments and plugin code can throw anything. A message is
// kept only where the browser or the app writes it itself.

import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { AppError } from './errors';
import { MediaError } from './media/errors';
import { ConnectionError } from './transport/http';

/** Plugins run in this WebView as modules imported from a Blob URL (`plugins/host.svelte.ts`) */
export const PLUGIN_URL = /disnans-plugin:\/\/|blob:/;

/** DOMException names whose messages the browser writes itself (microphone, camera, audio, screen) */
const BROWSER_DOM_ERRORS = new Set([
  'AbortError',
  'InvalidStateError',
  'NotAllowedError',
  'NotFoundError',
  'NotReadableError',
  'NotSupportedError',
  'OverconstrainedError',
  'SecurityError',
  'TimeoutError',
]);

/** Svelte's production errors are a link to their explanation */
const SVELTE_ERROR = /^https:\/\/svelte\.dev\/e\/[a-z0-9_]+$/;

const WORD = /^[\w.-]{1,40}$/;

/**
 * Removes the values a message can quote: strings in double quotes or backticks (also cut ones, as in
 * ProseMirror's preview of a node), and the string a V8 TypeError ends with.
 */
function maskQuoted(text: string): string {
  return text
    .replace(/"(?:[^"\\]|\\[\s\S])*(?:"|$)/g, '"…"')
    .replace(/`[^`]*(?:`|$)/g, '`…`')
    .replace(/\b(on (?:string|number|bigint|symbol) )'[\s\S]*$/, "$1'…'")
    .replace(/\b(to search for '[^']*' in )[\s\S]*$/, '$1…');
}

/** Whether plugin code made the error: its stack passes through a plugin's module */
export function fromPlugin(e: unknown): boolean {
  const stack = (e as { stack?: unknown } | null | undefined)?.stack;
  return typeof stack === 'string' && PLUGIN_URL.test(stack);
}

/** `name status=… code=…`: the kind of an error, without its message */
export function errorKind(e: unknown): string {
  if (typeof e !== 'object' || e === null) return typeof e;
  const o = e as { name?: unknown; code?: unknown; status?: unknown };
  const name = typeof o.name === 'string' && WORD.test(o.name) ? o.name : 'object';
  const status = typeof o.status === 'number' ? ` status=${o.status}` : '';
  const code = typeof o.code === 'string' && WORD.test(o.code) ? ` code=${o.code}` : '';
  return `${name}${status}${code}`;
}

/** The kind of an error, and its message where that cannot quote data */
export function errorForLog(e: unknown): string {
  const kind = errorKind(e);
  if (typeof e !== 'object' || e === null) return kind;
  const message = (e as { message?: unknown }).message;
  return typeof message === 'string' && writesItsMessage(e, message) ? `${kind}: ${maskQuoted(message)}` : kind;
}

function writesItsMessage(e: object, message: string): boolean {
  // The app's own text, also when a plugin's call led to it
  if (e instanceof AppError || e instanceof ConnectionError || e instanceof MediaError) return true;
  // A plugin's error can say anything
  if (fromPlugin(e)) return false;
  if (SVELTE_ERROR.test(message)) return true;
  if (typeof DOMException !== 'undefined' && e instanceof DOMException) return BROWSER_DOM_ERRORS.has(e.name);
  return e instanceof TypeError || e instanceof ReferenceError || e instanceof RangeError;
}

/**
 * An error of one of the app's Rust commands (a string): the reason stays, quoted values are removed
 * (parsers quote what they read).
 */
export function commandErrorForLog(e: unknown): string {
  if (typeof e !== 'string') return errorForLog(e);
  return maskQuoted(e);
}

/** A server address without user, password, query and fragment */
export function urlForLog(url: string): string {
  try {
    const u = new URL(url);
    return u.host ? `${u.protocol}//${u.host}${u.pathname}` : '(url)';
  } catch {
    return '(url)';
  }
}

const SERIAL_KEY = 'disnans.logSerial';
let serial = 0;

/**
 * Numbers a line about a change of state (connection, foreground, call). The log writes a repeated
 * line only once in a while, so without a number the times of the repeats would be lost. The count
 * goes on after the page is loaded again.
 */
export function numbered(line: string): string {
  serial = Math.max(serial, Number(getItem(SERIAL_KEY, 'session')) || 0) + 1;
  setItem(SERIAL_KEY, String(serial), 'session');
  return `${line} #${serial}`;
}
