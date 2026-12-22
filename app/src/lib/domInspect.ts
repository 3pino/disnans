/**
 * Read-only DOM serializer for `disnans dom`. It never changes the DOM, and redacts secrets.
 * Names and field names match src-tauri/src/dom_inspect.rs.
 */
export const DOM_INSPECT_EVENT = 'dom-inspect-request';
export const DOM_INSPECT_STATUS_COMMAND = 'dom_inspect_status';
export const DOM_INSPECT_SET_ENABLED_COMMAND = 'dom_inspect_set_enabled';
export const DOM_INSPECT_REPLY_COMMAND = 'dom_inspect_reply';

export type DomInspectQuery = {
  selector?: string | null;
  maxDepth?: number | null;
  maxBytes: number;
  limit: number;
};

export type TruncationReason = 'limit' | 'max_depth' | 'max_bytes';

export type WebDomReply = {
  ok: boolean;
  title?: string;
  totalMatches?: number;
  returnedMatches?: number;
  truncated?: boolean;
  truncationReasons?: TruncationReason[];
  html?: string;
  code?: string;
  message?: string;
};

const REDACTED = '[REDACTED]';
const TRUNCATED_MARK = '<!-- truncated -->';
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const URL_ATTRIBUTES = new Set(['href', 'xlink:href', 'src', 'srcset', 'action', 'formaction', 'poster', 'data']);
const SENSITIVE_KEY = /(^|[-_.\s])(password|passwd|pwd|secret|token|apikey|api[-_]?key|auth|authorization|bearer|credential|cookie|session[-_]?id|private[-_]?key|signing[-_]?key)($|[-_.\s])/i;
const SENSITIVE_ATTRIBUTE = /(password|passwd|pwd|secret|token|apikey|api[-_]?key|authorization|bearer|credential|cookie|private[-_]?key|access[-_]?key)/i;
const SENSITIVE_PARAM = /^(token|access_token|auth|key|api_key|apikey|secret|password|sig|signature|session|ticket|code)$/i;
const SENSITIVE_AUTOCOMPLETE = /(password|one-time-code|cc-number|cc-csc)/i;

const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

function redactText(text: string): string {
  return text
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, `Bearer ${REDACTED}`)
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, REDACTED);
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (text: string): string => escapeText(text).replace(/"/g, '&quot;');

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
    return `data:${mediaType};[omitted ${trimmed.length} chars]`;
  }
  return url
    .replace(/([a-z][a-z0-9+.-]*:\/\/|^\s*\/\/)[^/?#\s]*@/gi, `$1${REDACTED}@`)
    .replace(/([?&#;])([^=&#?;\s]+)=([^&#\s]*)/g, (all, separator: string, name: string) =>
      SENSITIVE_PARAM.test(decodeName(name)) ? `${separator}${name}=${REDACTED}` : all);
}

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

function sanitizeAttribute(name: string, value: string, secretField: boolean): string {
  if (value === '') return value;
  if ((secretField && name === 'value') || SENSITIVE_ATTRIBUTE.test(name)) return REDACTED;
  if (name === 'srcset') return value.split(/(\s+)/).map(sanitizeUrl).join('');
  return redactText(URL_ATTRIBUTES.has(name) ? sanitizeUrl(value) : value);
}

/** Collects output within a UTF-8 byte budget. A chunk is never split inside a code point. */
class Writer {
  private parts: { text: string; size: number }[] = [];
  private used = 0;
  full = false;

  constructor(private readonly maxBytes: number) {}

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
  writeText(raw: string, escape: (text: string) => string): void {
    if (this.full || this.write(escape(raw))) return;
    let room = this.maxBytes - TRUNCATED_MARK.length - this.used;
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
    if (this.full) {
      while (this.parts.length && this.used + TRUNCATED_MARK.length > this.maxBytes) {
        this.used -= this.parts.pop()!.size;
      }
      if (this.used + TRUNCATED_MARK.length <= this.maxBytes) this.push(TRUNCATED_MARK, TRUNCATED_MARK.length);
    }
    return this.parts.map((part) => part.text).join('');
  }
}

type Context = { writer: Writer; maxDepth: number; reasons: Set<TruncationReason> };

function serializeElement(context: Context, element: Element, depth: number, directRoot: boolean): void {
  const { writer } = context;
  const tag = element.localName;
  const secretField = isSecretField(element);
  let open = `<${tag}`;
  for (const { name, value } of element.attributes) {
    open += ` ${name}="${escapeAttribute(sanitizeAttribute(name, value, secretField))}"`;
  }
  if (!writer.write(`${open}>`)) return;
  if (VOID_ELEMENTS.has(tag)) return;

  const close = `</${tag}>`;
  const text = element.textContent ?? '';
  if (tag === 'script') {
    writer.write('<!-- [omitted] -->');
  } else if (tag === 'style') {
    if (directRoot) writer.writeText(text, (raw) => raw);
    else writer.write(`<!-- [omitted ${byteLength(text)} bytes] -->`);
  } else if (tag === 'textarea' && secretField) {
    if (text) writer.write(REDACTED);
  } else {
    const parent: ParentNode = tag === 'template' && 'content' in element ? (element as HTMLTemplateElement).content : element;
    const children = [...parent.childNodes].filter((node) => node.nodeType === 1 || node.nodeType === 3);
    if (children.length && depth >= context.maxDepth) {
      context.reasons.add('max_depth');
      writer.write('<!-- ... -->');
    } else {
      for (const child of children) {
        if (writer.full) return;
        if (child.nodeType === 1) serializeElement(context, child as Element, depth + 1, false);
        else writer.writeText(redactText(child.nodeValue ?? ''), escapeText);
      }
    }
  }
  writer.write(close);
}

export function captureDomSnapshot(doc: Document, query: DomInspectQuery): WebDomReply {
  const selector = query.selector ?? null;
  let matched: Element[];
  if (selector === null) {
    matched = doc.documentElement ? [doc.documentElement] : [];
  } else {
    try {
      matched = [...doc.querySelectorAll(selector)];
    } catch (error) {
      return { ok: false, code: 'invalid_selector', message: error instanceof Error ? error.message : String(error) };
    }
  }

  const reasons = new Set<TruncationReason>();
  const writer = new Writer(query.maxBytes);
  const context: Context = { writer, maxDepth: query.maxDepth ?? Number.POSITIVE_INFINITY, reasons };
  const taken = selector === null ? matched : matched.slice(0, query.limit);
  if (taken.length < matched.length) reasons.add('limit');

  if (selector === null && doc.doctype) writer.write('<!DOCTYPE html>\n');
  let returned = 0;
  for (const element of taken) {
    if (returned > 0) writer.write('\n');
    if (writer.full) break;
    returned += 1;
    serializeElement(context, element, 0, selector !== null);
  }
  if (writer.full) reasons.add('max_bytes');

  return {
    ok: true,
    title: redactText(doc.title),
    totalMatches: matched.length,
    returnedMatches: returned,
    truncated: reasons.size > 0,
    truncationReasons: [...reasons],
    html: writer.finish(),
  };
}
