// How errors and addresses are written into the diagnostic log. Reports can be sent to the server, and
// error messages can quote data: server errors name attachments, parser errors quote their input,
// Tauri commands quote their arguments and plugin code can throw anything. A message is kept only
// where the browser or the app writes it itself.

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

/** `name status=… code=…`, and the message where it cannot quote data */
export function errorForLog(e: unknown): string {
  if (typeof e !== 'object' || e === null) return typeof e;
  const o = e as { name?: unknown; message?: unknown; code?: unknown; status?: unknown };
  const name = typeof o.name === 'string' && WORD.test(o.name) ? o.name : 'object';
  const status = typeof o.status === 'number' ? ` status=${o.status}` : '';
  const code = typeof o.code === 'string' && WORD.test(o.code) ? ` code=${o.code}` : '';
  const message = typeof o.message === 'string' && writesItsMessage(e, name) ? `: ${maskQuoted(o.message)}` : '';
  return `${name}${status}${code}${message}`;
}

function writesItsMessage(e: object, name: string): boolean {
  // Connection and media errors carry the app's own text
  if (name === 'ConnectionError' || name === 'MediaError') return true;
  if (typeof DOMException !== 'undefined' && e instanceof DOMException) return BROWSER_DOM_ERRORS.has(name);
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
