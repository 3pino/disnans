/**
 * `disnans dev dom`: reads the DOM without changing it, and redacts secrets.
 * The field names of the result match DomResult in crates/client-core/src/dev_ipc.rs.
 */
export type DomMode =
  | { kind: 'outer' | 'inner' | 'text' | 'count' }
  | { kind: 'attr'; name: string }
  | { kind: 'css'; prop: string };

export type DomQuery = {
  selector: string;
  mode: DomMode;
  all: boolean;
  maxDepth?: number | null;
  maxBytes: number;
  limit: number;
};

/** `present` is false for a missing attribute. */
export type DomMatch = { present: boolean; value: string | null };

export type DomResult = {
  total: number;
  returned: number;
  truncated: boolean;
  truncated_bytes: boolean;
  truncated_depth: boolean;
  matches: DomMatch[];
};

export type DomCapture =
  | { ok: true; result: DomResult }
  | { ok: false; code: 'invalid_selector' | 'no_match'; message: string };

const REDACTED = '[REDACTED]';
const TRUNCATED_MARK = '<!-- truncated -->';
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data']);
const SENSITIVE_KEY = /(^|[-_.\s])(password|passwd|pwd|secret|token|apikey|api[-_]?key|auth|authorization|bearer|credential|cookie|session[-_]?id|private[-_]?key|signing[-_]?key)($|[-_.\s])/i;
const SENSITIVE_ATTRIBUTE = /(password|passwd|token|secret|authorization|api[-_]?key|cookie|credential|private[-_]?key|access[-_]?key)|(^|[-_:])(pwd|auth|session)($|[-_:])/i;
const SENSITIVE_PARAM = /^(token|access_token|auth|secret|key|apikey|api_key|password|sig|signature|session|ticket|jwt|code)$/i;
const SENSITIVE_AUTOCOMPLETE = /(password|one-time-code|cc-number|cc-csc)/i;

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

function decodeName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

function sanitizeUrl(url: string): string {
  const trimmed = url.trim();
  if (/^data:/i.test(trimmed)) {
    if (trimmed.length <= 128) return url;
    const mediaType = trimmed.slice(5).split(/[;,]/, 1)[0]!.slice(0, 64);
    return `data:${mediaType};[OMITTED]`;
  }
  return url
    .replace(/([a-z][a-z0-9+.-]*:\/\/|^\s*\/\/)[^/?#\s]*@/gi, `$1${REDACTED}@`)
    .replace(/([?&#;])([^=&#?;\s]+)=([^&#\s"'<>]*)/g, (all, separator: string, name: string) =>
      SENSITIVE_PARAM.test(decodeName(name)) ? `${separator}${name}=${REDACTED}` : all);
}

/** Secrets that can appear anywhere in text. */
function redactText(text: string): string {
  return text
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi, sanitizeUrl)
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, `Bearer ${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, REDACTED);
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text: string): string => escapeText(text).replace(/"/g, '&quot;');

/** A form field whose value must not leave the app. */
function isSecretField(element: Element): boolean {
  const tag = element.localName;
  if (tag !== 'input' && tag !== 'textarea') return false;
  if (tag === 'input') {
    if (element.getAttribute('type')?.trim().toLowerCase() === 'password') return true;
    if (SENSITIVE_AUTOCOMPLETE.test(element.getAttribute('autocomplete') ?? '')) return true;
  }
  return [...element.attributes].some(({ name, value }) => {
    if (name.startsWith('data-')) return SENSITIVE_KEY.test(name) || SENSITIVE_KEY.test(value);
    return (name === 'name' || name === 'id' || name === 'class' || name === 'aria-label') && SENSITIVE_KEY.test(value);
  });
}

function sanitizeAttribute(element: Element, name: string, value: string): string {
  if (value === '') return value;
  const lower = name.toLowerCase();
  if ((lower === 'value' && isSecretField(element)) || SENSITIVE_ATTRIBUTE.test(lower)) return REDACTED;
  if (lower === 'srcset') return value.split(/(\s+)/).map(sanitizeUrl).join('');
  return redactText(URL_ATTRIBUTES.has(lower) ? sanitizeUrl(value) : value);
}

/** Collects output within a UTF-8 byte budget. A chunk is never split inside a code point. */
class Writer {
  private parts: { text: string; size: number }[] = [];
  used = 0;
  full = false;

  constructor(private readonly maxBytes: number, private readonly mark: string) {}

  private push(text: string, size: number): void {
    this.parts.push({ text, size });
    this.used += size;
  }

  /** Writes markup as a whole, or not at all. */
  write(text: string): boolean {
    if (this.full) return false;
    const size = byteLength(text);
    if (this.used + size > this.maxBytes) {
      this.full = true;
      return false;
    }
    this.push(text, size);
    return true;
  }

  /** Writes text, keeping as much of it as fits. */
  writeText(raw: string, escape: (text: string) => string = (text) => text): void {
    if (this.full || this.write(escape(raw))) return;
    let room = this.maxBytes - this.mark.length - this.used;
    let prefix = '';
    for (const char of raw) {
      const escaped = escape(char);
      const size = byteLength(escaped);
      if (size > room) break;
      prefix += escaped;
      room -= size;
    }
    if (prefix) this.push(prefix, byteLength(prefix));
  }

  finish(): string {
    if (this.full && this.mark) {
      while (this.parts.length && this.used + this.mark.length > this.maxBytes) {
        this.used -= this.parts.pop()!.size;
      }
      if (this.used + this.mark.length <= this.maxBytes) this.push(this.mark, this.mark.length);
    }
    return this.parts.map((part) => part.text).join('');
  }
}

type Context = { writer: Writer; maxDepth: number; depthCut: boolean };

function childNodesOf(element: Element): ChildNode[] {
  const parent: ParentNode = element.localName === 'template' && 'content' in element ? (element as HTMLTemplateElement).content : element;
  return [...parent.childNodes].filter((node) => node.nodeType === 1 || node.nodeType === 3);
}

/** The children of an element (its innerHTML). */
function serializeChildren(context: Context, element: Element, depth: number, directRoot: boolean): void {
  const { writer } = context;
  const tag = element.localName;
  const text = element.textContent ?? '';
  if (tag === 'script') {
    writer.write('<!-- script omitted -->');
  } else if (tag === 'style') {
    if (directRoot) writer.writeText(redactText(text));
    else writer.write('<!-- style omitted -->');
  } else if (tag === 'textarea' && isSecretField(element)) {
    if (text) writer.write(REDACTED);
  } else {
    const children = childNodesOf(element);
    if (children.length && depth >= context.maxDepth) {
      context.depthCut = true;
      writer.write('<!-- ... -->');
      return;
    }
    for (const child of children) {
      if (writer.full) return;
      if (child.nodeType === 1) serializeElement(context, child as Element, depth + 1, false);
      else writer.writeText(redactText(child.nodeValue ?? ''), escapeText);
    }
  }
}

function serializeElement(context: Context, element: Element, depth: number, directRoot: boolean): void {
  const { writer } = context;
  const tag = element.localName;
  let open = `<${tag}`;
  for (const { name, value } of element.attributes) {
    open += ` ${name}="${escapeAttribute(sanitizeAttribute(element, name, value))}"`;
  }
  if (!writer.write(`${open}>`) || VOID_ELEMENTS.has(tag)) return;
  serializeChildren(context, element, depth, directRoot);
  writer.write(`</${tag}>`);
}

/** textContent without script, style and secret field contents. */
function textOf(element: Element, directRoot: boolean): string {
  const tag = element.localName;
  if (tag === 'script') return directRoot ? '<!-- script omitted -->' : '';
  if (tag === 'style' && !directRoot) return '';
  if (tag === 'textarea' && isSecretField(element)) return element.textContent ? REDACTED : '';
  return childNodesOf(element)
    .map((child) => (child.nodeType === 1 ? textOf(child as Element, false) : (child.nodeValue ?? '')))
    .join('');
}

/** The value of one match before the byte limit; null for a missing attribute. */
function plainValue(element: Element, mode: DomMode): string | null {
  switch (mode.kind) {
    case 'text':
      return redactText(textOf(element, true));
    case 'attr': {
      const value = element.getAttribute(mode.name);
      return value === null ? null : sanitizeAttribute(element, mode.name, value);
    }
    case 'css': {
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      return redactText(style?.getPropertyValue(mode.prop).trim() ?? '');
    }
    default:
      return null;
  }
}

export function captureDom(doc: Document, query: DomQuery): DomCapture {
  let matched: Element[];
  try {
    matched = [...doc.querySelectorAll(query.selector)];
  } catch (error) {
    return { ok: false, code: 'invalid_selector', message: error instanceof Error ? error.message : String(error) };
  }
  const { mode } = query;
  const result: DomResult = { total: matched.length, returned: 0, truncated: false, truncated_bytes: false, truncated_depth: false, matches: [] };
  if (mode.kind === 'count') return { ok: true, result };
  if (matched.length === 0) return { ok: false, code: 'no_match', message: query.selector };

  const taken = matched.slice(0, query.all ? query.limit : 1);
  const markup = mode.kind === 'outer' || mode.kind === 'inner';
  let room = query.maxBytes;
  for (const element of taken) {
    const writer = new Writer(room, markup ? TRUNCATED_MARK : '');
    const context: Context = { writer, maxDepth: query.maxDepth ?? Number.POSITIVE_INFINITY, depthCut: false };
    let present = true;
    if (mode.kind === 'outer') serializeElement(context, element, 0, true);
    else if (mode.kind === 'inner') serializeChildren(context, element, 0, true);
    else {
      const value = plainValue(element, mode);
      if (value === null) present = false;
      else writer.writeText(value);
    }
    const value = writer.finish();
    result.matches.push({ present, value: present ? value : null });
    result.truncated_depth ||= context.depthCut;
    room -= writer.used;
    if (writer.full) {
      result.truncated_bytes = true;
      break;
    }
  }
  result.returned = result.matches.length;
  const limited = query.all && matched.length > query.limit;
  result.truncated = result.truncated_bytes || result.truncated_depth || limited;
  return { ok: true, result };
}
