// What a press of a format button (components/FormatBar.svelte, on Android) does to the text being written.
// A press on a selection puts the format on it, or takes it off. A press at the cursor puts a pair of symbols
// there to type between, and the next press leaves it. The symbols are the ones lib/composer/live.ts draws and
// Rust's parser reads; where one of them would not be read, another way of writing the format is taken.
// Superscript and subscript have no symbols: they are tags, and marks in the rich composer (lib/composer/schema.ts).
// The rich composer uses applyFormat (a ProseMirror command), the plain one formatText.
import type { MarkType, Node as PMNode, NodeType, ResolvedPos } from 'prosemirror-model';
import { liftListItem, wrapInList } from 'prosemirror-schema-list';
import { TextSelection, type Command, type EditorState, type Transaction } from 'prosemirror-state';
import { canJoin, liftTarget } from 'prosemirror-transform';
import { parseInline, type Span as SymbolSpan } from './live';
import { schema } from './schema';

export type ScriptFormat = 'sup' | 'sub';
export type InlineFormat = 'bold' | 'italic' | 'strike' | 'highlight' | 'code' | ScriptFormat;
export type BlockFormat = 'quote' | 'bulletList' | 'orderedList' | 'codeBlock';
export type ComposerFormat = InlineFormat | BlockFormat;

/** A format in a line's text: one written with symbols (lib/composer/live.ts), or a `<sup>` / `<sub>` */
type Span = Omit<SymbolSpan, 'format'> & { format: SymbolSpan['format'] | ScriptFormat };

const isScript = (f: string): f is ScriptFormat => f === 'sup' || f === 'sub';
const isInline = (f: ComposerFormat): f is InlineFormat =>
  f === 'bold' || f === 'italic' || f === 'strike' || f === 'highlight' || f === 'code' || isScript(f);
const otherScript = (f: ScriptFormat): ScriptFormat => (f === 'sup' ? 'sub' : 'sup');

// ---- inline formats in one line ----

/** One replacement in a line or a text: [from, to) becomes insert */
export type Change = { from: number; to: number; insert: string };
/** What a press does to a line: the changes (offsets in the line as it was) and the selection in the line after them */
export type LineEdit = { changes: Change[]; from: number; to: number };

/** The symbols of a format (the first is the usual one) */
const MARKS: Record<InlineFormat, string[]> = { bold: ['**'], italic: ['*', '_'], strike: ['~~'], highlight: ['=='], code: ['`'], sup: [], sub: [] };
/** A format that has a tag: sup and sub have only that, bold and italic where their symbols are not read (the writer does the same, lib/composer/markdown.ts) */
const TAGS: Partial<Record<InlineFormat, string>> = { bold: 'b', italic: 'i', sup: 'sup', sub: 'sub' };

/** What is written before and after the text of a format (the usual way) */
const pairOf = (format: InlineFormat): [string, string] =>
  isScript(format) ? [`<${format}>`, `</${format}>`] : [MARKS[format][0], MARKS[format][0]];
/** Symbols that can stand around an empty cursor (longer ones first) */
const PAIRS = ['**', '__', '~~', '==', '*', '_', '`'];

const isSpace = (c: string | undefined) => c !== undefined && /\s/u.test(c);
const isWord = (c: string | undefined) => c !== undefined && /[_\p{L}\p{N}]/u.test(c);

/** A line being edited: symbols are put in and taken out, and the selection [a, b] is followed through it */
function draft(line: string) {
  const chars = line.split(''); // UTF-16 units, so that offsets are the document's
  /** Put at a position, before the selection that starts there / after the selection that ends there */
  const opens: string[] = [];
  const closes: string[] = [];
  return {
    open(at: number, s: string) {
      opens[at] = (opens[at] ?? '') + s;
    },
    close(at: number, s: string) {
      closes[at] = (closes[at] ?? '') + s;
    },
    put(at: number, s: string) {
      chars[at] = s;
    },
    drop([from, to]: [number, number]) {
      for (let i = from; i < to; i++) chars[i] = '';
    },
    /** The text of [from, to) as it is now */
    inner(from: number, to: number) {
      return chars.slice(from, to).join('');
    },
    done(a: number, b: number): LineEdit {
      const changes: Change[] = [];
      let from = 0;
      let to = 0;
      let length = 0; // of the line written so far
      for (let p = 0; p <= line.length; p++) {
        const added = (opens[p] ?? '') + (closes[p] ?? '');
        const kept = p === line.length ? '' : chars[p];
        length += (opens[p] ?? '').length;
        if (p === a) from = length;
        if (p === b) to = length;
        length += (closes[p] ?? '').length + kept.length;
        const changed = p < line.length && kept !== line[p];
        if (!added && !changed) continue;
        const next = { from: p, to: changed ? p + 1 : p, insert: added + (changed ? kept : '') };
        const last = changes[changes.length - 1];
        if (last && last.to === p) {
          last.to = next.to;
          last.insert += next.insert;
        } else {
          changes.push(next);
        }
      }
      return { changes, from, to };
    },
  };
}

const unchanged = (from: number, to = from): LineEdit => ({ changes: [], from, to });

/** The formats of a line: the ones written with symbols, and `<sup>` / `<sub>` */
function spansOf(line: string): Span[] {
  const spans: Span[] = parseInline(line).spans;
  const code = spans.filter((s) => s.format === 'code');
  const open: { format: ScriptFormat; at: [number, number] }[] = [];
  const tags: Span[] = [];
  for (const m of line.matchAll(/<(\/?)(sup|sub)>/gi)) {
    const at: [number, number] = [m.index, m.index + m[0].length];
    // inside code a tag is text
    if (code.some((s) => at[0] >= s.open[1] && at[1] <= s.close[0])) continue;
    const format = m[2].toLowerCase() as ScriptFormat;
    if (!m[1]) {
      open.push({ format, at });
      continue;
    }
    const i = open.map((o) => o.format).lastIndexOf(format);
    if (i >= 0) tags.push({ format, open: open.splice(i)[0].at, close: at });
  }
  return [...spans, ...tags].sort((a, b) => a.open[0] - b.open[0]);
}

/** The innermost span of a format that has the whole selection inside */
function around(spans: Span[], format: InlineFormat, a: number, b: number): Span | undefined {
  return spans.filter((s) => s.format === format && s.open[1] <= a && b <= s.close[0]).pop();
}

/** The tag of a format right around the selection, inside it or outside: the ranges of the two tags */
function tagAround(line: string, format: InlineFormat, a: number, b: number): [[number, number], [number, number]] | null {
  const tag = TAGS[format];
  if (!tag) return null;
  const [o, c] = [`<${tag}>`, `</${tag}>`];
  if (line.slice(Math.max(0, a - o.length), a) === o && line.startsWith(c, b)) return [[a - o.length, a], [b, b + c.length]];
  if (b - a >= o.length + c.length && line.startsWith(o, a) && line.slice(b - c.length, b) === c) return [[a, a + o.length], [b - c.length, b]];
  return null;
}

/** The text that a selection is about: without the spaces and the symbols at its edges. A cursor stays where it is */
function textRange(line: string, spans: Span[], from: number, to: number): [number, number] {
  // nor does it end in the middle of a symbol
  const snap = (pos: number) => spans.flatMap((s) => [s.open, s.close]).find(([p, q]) => pos > p && pos < q)?.[0] ?? pos;
  const skip = (i: number) =>
    isSpace(line[i]) || spans.some((s) => (i >= s.open[0] && i < s.open[1]) || (i >= s.close[0] && i < s.close[1]));
  let [a, b] = [snap(from), snap(to)];
  const start = a;
  while (a < b && skip(a)) a++;
  while (b > a && skip(b - 1)) b--;
  // nothing but spaces and symbols is selected: the cursor at their start
  return a === b ? [start, start] : [a, b];
}

/** Whether the selection of a line has the format already */
export function isFormatted(line: string, from: number, to: number, format: InlineFormat): boolean {
  const spans = spansOf(line);
  const [a, b] = textRange(line, spans, from, to);
  return around(spans, format, a, b) !== undefined || tagAround(line, format, a, b) !== null || (from < to && tagAround(line, format, from, to) !== null);
}

/** What one press of an inline format does to a line with the selection [from, to] (from === to: a cursor) */
export function editLine(line: string, from: number, to: number, format: InlineFormat): LineEdit {
  const spans = spansOf(line);
  const [a, b] = textRange(line, spans, from, to);
  // a tag is looked for around the selection as it is too: it may have a symbol at its edge (`<b>*x* y</b>`)
  const tag = tagAround(line, format, a, b) ?? (from < to ? tagAround(line, format, from, to) : null);
  if (tag) return remove(line, spans, { open: tag[0], close: tag[1] }, a, b);
  if (isScript(format)) {
    const other = around(spans, otherScript(format), a, b);
    if (other) return swapScript(line, other, a, b, format);
  }
  return a === b ? atCursor(line, spans, a, format) : onSelection(line, spans, a, b, format);
}

/** Inside subscript a press of superscript (and the other way round) turns it into that; at an end of it, the new one goes beside it */
function swapScript(line: string, other: Span, a: number, b: number, format: ScriptFormat): LineEdit {
  const d = draft(line);
  const [open, close] = pairOf(format);
  const empty = other.open[1] === other.close[0];
  if (a === b && !empty && (a === other.open[1] || a === other.close[0])) {
    const at = a === other.close[0] ? other.close[1] : other.open[0];
    d.open(at, open);
    d.close(at, close);
    return d.done(at, at);
  }
  d.drop(other.open);
  d.drop(other.close);
  d.open(other.open[0], open);
  d.close(other.close[0], close);
  // the two tags are as long as each other, so the selection stays where it was
  return { ...d.done(a, b), from: a, to: b };
}

/** The symbols (or tags) of a format taken off */
function remove(line: string, spans: Span[], own: Pick<Span, 'open' | 'close'>, a: number, b: number): LineEdit {
  const d = draft(line);
  d.drop(own.open);
  d.drop(own.close);
  // `_x_` right beside these symbols is read; next to a word without them it is not, so it goes back to `*x*`
  for (const s of spans) {
    if (s.format !== 'italic' || line[s.open[0]] !== '_') continue;
    const first = s.open[0] === own.open[1];
    const last = s.close[1] === own.close[0];
    const left = s.close[1] === own.open[0];
    const right = s.open[0] === own.close[1];
    if (!first && !last && !left && !right) continue;
    const before = line[first ? own.open[0] - 1 : right ? own.close[0] - 1 : s.open[0] - 1];
    const after = line[last ? own.close[1] : left ? own.open[1] : s.close[1]];
    if (isWord(before) || isWord(after)) {
      d.put(s.open[0], '*');
      d.put(s.close[0], '*');
    }
  }
  return d.done(a, b);
}

/**
 * The symbols to write around [a, b], or null when none would be read there.
 * With bold, an italic `*` that would touch the new `**` (and read as `***`) is rewritten with `_` in the draft
 */
function marksFor(line: string, spans: Span[], d: ReturnType<typeof draft>, a: number, b: number, format: InlineFormat): [string, string] | null {
  if (isScript(format)) return pairOf(format);
  const tags: [string, string] | null = TAGS[format] ? [`<${TAGS[format]}>`, `</${TAGS[format]}>`] : null;
  const prev = line[a - 1];
  const next = line[b];
  if (format === 'italic') {
    const inner = d.inner(a, b);
    if (![prev, next, inner[0], inner.at(-1)].includes('*')) return ['*', '*'];
    if (!isWord(prev) && !isWord(next)) return ['_', '_'];
    return tags;
  }
  if (format === 'bold') {
    for (const s of spans) {
      if (s.format !== 'italic' || line[s.open[0]] !== '*') continue;
      // inside the new `**` at one of its ends, or right beside it
      if (s.open[1] !== a && s.open[0] !== a && s.close[0] !== b && s.close[1] !== b && s.close[1] !== a && s.open[0] !== b) continue;
      const openOk = s.open[0] === a || s.open[0] === b || !isWord(line[s.open[0] - 1]);
      const closeOk = s.close[1] === b || s.close[1] === a || !isWord(line[s.close[1]]);
      if (!openOk || !closeOk) return tags;
      d.put(s.open[0], '_');
      d.put(s.close[0], '_');
    }
  }
  return pairOf(format);
}

/** The selection made to take whole every format it only cuts into, so that symbols never cross. Inside code nothing is a format: the whole code is taken */
function grow(spans: Span[], from: number, to: number): [number, number] {
  let [a, b] = [from, to];
  for (let grown = true; grown; ) {
    grown = false;
    for (const s of spans) {
      const covers = a <= s.open[0] && b >= s.close[1];
      const inside = a >= s.open[1] && b <= s.close[0];
      if (covers || (inside && s.format !== 'code') || a >= s.close[1] || b <= s.open[0]) continue;
      a = Math.min(a, s.open[0]);
      b = Math.max(b, s.close[1]);
      grown = true;
    }
  }
  return [a, b];
}

function onSelection(line: string, spans: Span[], from: number, to: number, format: InlineFormat): LineEdit {
  const own = around(spans, format, from, to);
  if (own) return remove(line, spans, own, from, to);
  // Add. Symbols at the edges stay outside (the new ones go inside them)
  let [a, b] = grow(spans, from, to);
  // What stays selected: the text that was formatted
  let [x, y] = [a, b];
  if (format === 'bold') {
    // an italic right around the selection goes inside the bold
    for (const s of spans) {
      if (s.format !== 'italic' || line[s.open[0]] !== '*' || s.open[1] !== a || s.close[0] !== b) continue;
      [a, b] = [s.open[0], s.close[1]];
    }
  }
  const d = draft(line);
  // The same format inside goes (for code every format, and superscript and subscript take each other's place)
  for (const s of spans) {
    const goes = s.format === format || format === 'code' || (isScript(format) && isScript(s.format));
    if (s.open[0] < a || s.close[1] > b || !goes) continue;
    d.drop(s.open);
    d.drop(s.close);
  }
  if (format === 'code' && d.inner(a, b).includes('`')) return unchanged(from, to);
  let marks = marksFor(line, spans, d, a, b, format);
  if (!marks) return unchanged(from, to);
  // One right next to it goes on as one with it: two pairs side by side (`**a****b**`) would not be read
  const symbol = (s: Span) => line.slice(...s.open);
  let left = spans.find((s) => s.format === format && s.close[1] === a);
  let right = spans.find((s) => s.format === format && s.open[0] === b && (!left || symbol(s) === symbol(left)));
  const beside = left ?? right;
  if (beside) {
    const mark = symbol(beside);
    // the one new symbol of the joined pair has to be read where it goes
    const reads = (outer: string, inner: string) => inner !== mark[0] && (mark === '_' ? !isWord(outer) : outer !== mark[0]);
    // tags are read anywhere
    const fits =
      isScript(format) ||
      (!(format === 'bold' && marks[0] !== '**') &&
        (left !== undefined || reads(d.inner(a - 1, a), d.inner(a, a + 1))) &&
        (right !== undefined || reads(d.inner(b, b + 1), d.inner(b - 1, b))));
    if (fits) marks = [mark, line.slice(...beside.close)];
    else left = right = undefined;
  }
  if (left) d.drop(left.close);
  else d.open(a, marks[0]);
  if (right) d.drop(right.open);
  else d.close(b, marks[1]);
  return d.done(x, y);
}

/** The pairs of symbols right around a cursor with nothing typed yet (`**|**`): the one of the format */
function emptyPair(line: string, at: number, marks: string[]): [[number, number], [number, number]] | null {
  for (let k = 0; ; ) {
    const mark = PAIRS.find((m) => at - k - m.length >= 0 && line.startsWith(m, at + k) && line.slice(at - k - m.length, at - k) === m);
    if (!mark) return null;
    if (marks.includes(mark)) return [[at - k - mark.length, at - k], [at + k, at + k + mark.length]];
    k += mark.length;
  }
}

/** `**abc |**`: a space typed before the closing symbol keeps it from being read, so it is not among the spans */
function unread(line: string, spans: Span[], at: number, mark: string): { open: number } | null {
  const alone = (i: number) => line[i - 1] !== mark[0] && line[i + mark.length] !== mark[0];
  if (!line.startsWith(mark, at) || !alone(at)) return null;
  const open = line.lastIndexOf(mark, at - mark.length);
  if (open < 0 || open + mark.length > at || !alone(open)) return null;
  const taken = spans.some((s) => (open >= s.open[0] && open < s.open[1]) || (open >= s.close[0] && open < s.close[1]));
  return taken ? null : { open };
}

function atCursor(line: string, spans: Span[], at: number, format: InlineFormat): LineEdit {
  const d = draft(line);
  const marks = MARKS[format];
  // Inside the format: at an end of its text the cursor leaves it, in the middle the format is taken off
  const own = spans.filter((s) => s.format === format && s.open[1] <= at && at <= s.close[0]).pop();
  if (own) {
    if (at === own.close[0]) return unchanged(own.close[1]);
    return at === own.open[1] ? unchanged(own.open[0]) : remove(line, spans, own, at, at);
  }
  const empty = emptyPair(line, at, marks);
  if (empty) {
    d.drop(empty[0]);
    d.drop(empty[1]);
    return d.done(at, at);
  }
  for (const mark of marks) {
    const pending = unread(line, spans, at, mark);
    if (!pending) continue;
    const start = pending.open + mark.length;
    const text = line.slice(start, at);
    if (text.trim() === '') {
      d.drop([pending.open, start]);
      d.drop([at, at + mark.length]);
      return d.done(at, at);
    }
    // the spaces go outside, and the cursor after them
    const lead = text.length - text.trimStart().length;
    const trail = text.length - text.trimEnd().length;
    if (lead) {
      d.drop([start, start + lead]);
      d.open(pending.open, text.slice(0, lead));
    }
    if (!trail) return lead ? d.done(at + mark.length, at + mark.length) : unchanged(at + mark.length);
    d.drop([at - trail, at + mark.length]);
    d.open(at + mark.length, mark + text.slice(-trail));
    return d.done(at + mark.length, at + mark.length);
  }
  const tag = TAGS[format];
  if (tag && line.startsWith(`</${tag}>`, at) && line.lastIndexOf(`<${tag}>`, at) >= 0) return unchanged(at + tag.length + 3);
  // Right after or before the format: back inside it
  const after = spans.find((s) => s.format === format && s.close[1] === at);
  if (after) return unchanged(after.close[0]);
  const before = spans.find((s) => s.format === format && s.open[0] === at);
  if (before) return unchanged(before.open[1]);
  // Nothing is a format inside code: the pair goes around it
  if (format !== 'code') {
    const code = spans.find((s) => s.format === 'code' && s.open[1] <= at && at <= s.close[0]);
    const bare = line[at - 1] === '`' && line[at] === '`';
    if (code || bare) {
      const [start, end] = code ? [code.open[0], code.close[1]] : [at - 1, at + 1];
      const [open, close] = pairOf(format);
      d.open(start, open);
      d.close(end, close);
      return d.done(at, at);
    }
  }
  // `*|*` asked for bold: `**_|_**`, which is read, unlike `***`
  if (format === 'bold' && emptyPair(line, at, ['*'])) {
    d.put(at - 1, '**_');
    d.put(at, '_**');
    return d.done(at, at);
  }
  const written = marksFor(line, spans, d, at, at, format);
  if (!written) return unchanged(at);
  d.open(at, written[0]);
  d.close(at, written[1]);
  return d.done(at, at);
}

// ---- the plain input: the body as one text ----

/** One replacement of a text, and the selection after it */
export type TextEdit = Change & { selectionStart: number; selectionEnd: number };

const FENCE_OPEN = /^ {0,3}```\s*[^`\s]*\s*$/;
const FENCE_CLOSE = /^ {0,3}```\s*$/;
/** The markers of quotes and lists at the start of a line: formats go after them */
const BLOCK_PREFIX = /^(?:[ \t]*(?:>[ \t]?|(?:[-*+]|\d{1,9}[.)])[ \t]+))+/;
const BULLET = /^([ \t]*)[-*+][ \t]+/;
const ORDERED = /^([ \t]*)(\d{1,9})[.)][ \t]+/;

/** The pairs of fence lines of code blocks ([open, close]); an unclosed one ends after the last line */
function fences(lines: string[]): [number, number][] {
  const out: [number, number][] = [];
  let open: number | null = null;
  lines.forEach((line, i) => {
    if (open === null) {
      if (FENCE_OPEN.test(line)) open = i;
    } else if (FENCE_CLOSE.test(line)) {
      out.push([open, i]);
      open = null;
    }
  });
  if (open !== null) out.push([open, lines.length]);
  return out;
}

/** What one press does to the whole text of the plain input, with the selection [start, end]. null: nothing */
export function formatText(text: string, start: number, end: number, format: ComposerFormat): TextEdit | null {
  return isInline(format) ? inlineText(text, start, end, format) : blockText(text, start, end, format);
}

function inlineText(text: string, start: number, end: number, format: InlineFormat): TextEdit | null {
  const lines = text.split('\n');
  const code = fences(lines);
  const selected: { at: number; a: number; b: number; line: string }[] = [];
  let at = 0;
  lines.forEach((line, i) => {
    const lineStart = at;
    at += line.length + 1;
    if (end < lineStart || start > lineStart + line.length || code.some(([o, c]) => i >= o && i <= c)) return;
    const prefix = BLOCK_PREFIX.exec(line)?.[0].length ?? 0;
    const clamp = (p: number) => Math.max(prefix, Math.min(p - lineStart, line.length));
    const [a, b] = [clamp(start), clamp(end)];
    if (start === end || line.slice(a, b).trim() !== '') selected.push({ at: lineStart, a, b, line });
  });
  if (selected.length === 0) return null;
  // Lines that do not all have the format get it; when all have it, it is taken from all
  const bare = selected.filter((s) => !isFormatted(s.line, s.a, s.b, format));
  const edited = new Map((bare.length ? bare : selected).map((s) => [s, editLine(s.line, s.a, s.b, format)]));
  const changes: Change[] = [];
  let shift = 0;
  let selectionStart = -1;
  let selectionEnd = 0;
  for (const s of selected) {
    const edit = edited.get(s);
    if (selectionStart < 0) selectionStart = s.at + shift + (edit?.from ?? s.a);
    selectionEnd = s.at + shift + (edit?.to ?? s.b);
    for (const c of edit?.changes ?? []) {
      changes.push({ from: s.at + c.from, to: s.at + c.to, insert: c.insert });
      shift += c.insert.length - (c.to - c.from);
    }
  }
  if (changes.length === 0) return { from: start, to: start, insert: '', selectionStart, selectionEnd };
  const from = changes[0].from;
  const to = changes[changes.length - 1].to;
  let insert = '';
  let done = from;
  for (const c of changes) {
    insert += text.slice(done, c.from) + c.insert;
    done = c.to;
  }
  return { from, to, insert, selectionStart, selectionEnd };
}

function blockText(text: string, start: number, end: number, format: BlockFormat): TextEdit | null {
  const lines = text.split('\n');
  const starts: number[] = [];
  lines.reduce((at, line) => {
    starts.push(at);
    return at + line.length + 1;
  }, 0);
  const lineOf = (pos: number) => starts.filter((s) => s <= pos).length - 1;
  const first = lineOf(start);
  let last = lineOf(end);
  // a selection that ends at the start of a line does not take that line
  if (last > first && end === starts[last]) last--;

  if (format === 'codeBlock') return codeText(text, lines, starts, first, last, start, end);

  const picked = lines.slice(first, last + 1);
  let next: string[];
  if (format === 'quote') {
    const quoted = (l: string) => /^ {0,3}>/.test(l);
    next = picked.every(quoted) ? picked.map((l) => l.replace(/^( {0,3})> ?/, '$1')) : picked.map((l) => (quoted(l) ? l : `> ${l}`));
  } else {
    // a list inside a quote keeps the quote's marker in front
    const parts = picked.map((l) => /^((?: {0,3}>[ \t]?)*)(.*)$/s.exec(l)!);
    const own = format === 'bulletList' ? BULLET : ORDERED;
    const all = parts.every((p) => own.test(p[2]));
    // a numbered list right above goes on
    let number = Number(ORDERED.exec(lines[first - 1] ?? '')?.[2] ?? 0);
    next = parts.map(([, quote, rest]) => {
      if (all) return quote + rest.replace(own, '$1');
      const marker = BULLET.exec(rest) ?? ORDERED.exec(rest);
      const indent = marker?.[1] ?? /^[ \t]*/.exec(rest)![0];
      const body = rest.slice(marker?.[0].length ?? indent.length);
      return `${quote}${indent}${format === 'bulletList' ? '- ' : `${++number}. `}${body}`;
    });
  }
  // A position keeps its distance to the end of its line (the markers are at the start)
  const moved = (pos: number) => {
    const i = lineOf(pos);
    if (i < first) return pos;
    if (i > last) return pos + next.join('\n').length - picked.join('\n').length;
    const col = Math.max(0, pos - starts[i] + next[i - first].length - lines[i].length);
    return starts[first] + next.slice(0, i - first).reduce((n, l) => n + l.length + 1, 0) + col;
  };
  return {
    from: starts[first],
    to: starts[last] + lines[last].length,
    insert: next.join('\n'),
    selectionStart: moved(start),
    selectionEnd: moved(end),
  };
}

function codeText(text: string, lines: string[], starts: number[], first: number, last: number, start: number, end: number): TextEdit {
  const block = fences(lines).find(([o, c]) => o <= first && last <= c);
  if (block) {
    const [open, close] = block;
    const inner = lines.slice(open + 1, close);
    const from = starts[open];
    const to = close < lines.length ? starts[close] + lines[close].length : text.length;
    const insert = inner.join('\n');
    const moved = (pos: number) => Math.max(from, Math.min(pos - (lines[open].length + 1), from + insert.length));
    return { from, to, insert, selectionStart: moved(start), selectionEnd: moved(end) };
  }
  const from = starts[first];
  const to = starts[last] + lines[last].length;
  const insert = `\`\`\`\n${text.slice(from, to)}\n\`\`\``;
  return { from, to, insert, selectionStart: start + 4, selectionEnd: Math.min(end, to) + 4 };
}

// ---- the rich input: ProseMirror commands ----

/** One press of a format button */
export function applyFormat(format: ComposerFormat): Command {
  if (isScript(format)) return script(format);
  if (isInline(format)) return inline(format);
  if (format === 'quote') return quote;
  if (format === 'codeBlock') return codeBlock;
  return list(format === 'bulletList' ? schema.nodes.bullet_list : schema.nodes.ordered_list);
}

function inline(format: InlineFormat): Command {
  return (state, dispatch) => {
    const { from, to, empty, anchor, head } = state.selection;
    const lines: { at: number; a: number; b: number; text: string }[] = [];
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (node.type.spec.code) return false;
      // A mention or a file is one character, as in the positions
      const text = node.textBetween(0, node.content.size, undefined, '\uFFFC');
      const at = pos + 1;
      const clamp = (p: number) => Math.max(0, Math.min(p - at, text.length));
      const [a, b] = [clamp(from), clamp(to)];
      if (empty || text.slice(a, b).trim() !== '') lines.push({ at, a, b, text });
      return false;
    });
    if (lines.length === 0) return false;
    const bare = lines.filter((l) => !isFormatted(l.text, l.a, l.b, format));
    const edited = new Map((bare.length ? bare : lines).map((l) => [l, editLine(l.text, l.a, l.b, format)]));
    if (!dispatch) return true;
    const tr = state.tr;
    // from the end, so that the positions before a change stay
    for (const line of [...lines].reverse()) {
      for (const c of [...(edited.get(line)?.changes ?? [])].reverse()) {
        if (c.insert) tr.insertText(c.insert, line.at + c.from, line.at + c.to);
        else tr.delete(line.at + c.from, line.at + c.to);
      }
    }
    const [first, last] = [lines[0], lines[lines.length - 1]];
    const start = tr.mapping.map(first.at, -1) + (edited.get(first)?.from ?? first.a);
    const end = tr.mapping.map(last.at, -1) + (edited.get(last)?.to ?? last.b);
    tr.setSelection(TextSelection.create(tr.doc, anchor <= head ? start : end, anchor <= head ? end : start));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

/** Superscript or subscript where the cursor or the whole selection is (what the next letters get), for the button to show */
export function scriptAt(state: EditorState): ScriptFormat | null {
  const { from, to, empty, $from } = state.selection;
  const names: ScriptFormat[] = ['sup', 'sub'];
  if (empty) {
    const marks = state.storedMarks ?? $from.marks();
    return names.find((n) => schema.marks[n].isInSet(marks)) ?? null;
  }
  return (
    names.find((n) => {
      let all = true;
      let any = false;
      state.doc.nodesBetween(from, to, (node) => {
        if (!node.isInline) return true;
        any = true;
        if (!schema.marks[n].isInSet(node.marks)) all = false;
        return false;
      });
      return any && all;
    }) ?? null
  );
}

/** The text of a line around a cursor that has the mark, as positions in the document */
function markRun(state: EditorState, type: MarkType): [number, number] {
  const { $from } = state.selection;
  let from = $from.pos;
  let to = $from.pos;
  $from.parent.forEach((node, offset) => {
    const start = $from.start() + offset;
    if (!type.isInSet(node.marks) || start > to) return;
    if (start + node.nodeSize < from) return;
    from = Math.min(from, start);
    to = Math.max(to, start + node.nodeSize);
  });
  return [from, to];
}

/**
 * Superscript and subscript in the rich input: they are marks, shown as they will look.
 * At a cursor the mark is for what is typed next; in the middle of marked text it is taken off that text (or changed to the other one)
 */
function script(format: ScriptFormat): Command {
  return (state, dispatch) => {
    const type = schema.marks[format];
    const other = schema.marks[otherScript(format)];
    const { from, to, empty, $from } = state.selection;
    if (empty) {
      if (!$from.parent.isTextblock || $from.parent.type.spec.code) return false;
      const marks = state.storedMarks ?? $from.marks();
      const inside = (t: MarkType) => !!$from.nodeBefore && !!$from.nodeAfter && !!t.isInSet($from.nodeBefore.marks) && !!t.isInSet($from.nodeAfter.marks);
      const tr = state.tr;
      if (inside(type)) tr.removeMark(...markRun(state, type), type);
      else if (inside(other)) {
        const run = markRun(state, other);
        tr.removeMark(...run, other).addMark(...run, type.create());
      } else if (type.isInSet(marks)) tr.removeStoredMark(type);
      else tr.addStoredMark(type.create());
      dispatch?.(tr);
      return true;
    }
    // The same ranges as the other formats take: without the spaces and the symbols at the edges, and symbols are never cut
    const ranges: [number, number][] = [];
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isTextblock) return true;
      if (node.type.spec.code) return false;
      const text = node.textBetween(0, node.content.size, undefined, '\uFFFC');
      const at = pos + 1;
      const clamp = (p: number) => Math.max(0, Math.min(p - at, text.length));
      const spans = spansOf(text);
      const [a, b] = textRange(text, spans, clamp(from), clamp(to));
      if (a < b) {
        const [x, y] = grow(spans, a, b);
        ranges.push([at + x, at + y]);
      }
      return false;
    });
    if (ranges.length === 0) return false;
    const has = ([a, b]: [number, number]) => {
      let all = true;
      state.doc.nodesBetween(a, b, (node) => {
        if (node.isInline && !type.isInSet(node.marks)) all = false;
      });
      return all;
    };
    const off = ranges.every(has);
    const tr = state.tr;
    for (const range of ranges) {
      if (off) tr.removeMark(...range, type);
      // adding takes the other one off (the schema excludes it)
      else tr.addMark(...range, type.create());
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

/** The depth of the deepest node of one of the types around the whole selection */
function depthOf($from: ResolvedPos, to: number, ...types: NodeType[]): number | null {
  for (let d = $from.sharedDepth(to); d > 0; d--) if (types.includes($from.node(d).type)) return d;
  return null;
}

/** A list or a quote that is right next to one of its kind goes on as one with it */
function joinAround(tr: Transaction, pos: number, type: NodeType): void {
  const same = (at: number) => {
    const $at = tr.doc.resolve(at);
    return $at.nodeBefore?.type === type && $at.nodeAfter?.type === type && canJoin(tr.doc, at);
  };
  const after = pos + tr.doc.nodeAt(pos)!.nodeSize;
  if (same(after)) tr.join(after);
  if (same(pos)) tr.join(pos);
}

const quote: Command = (state, dispatch) => {
  const { $from, $to } = state.selection;
  const { blockquote, doc } = schema.nodes;
  if (depthOf($from, $to.pos, blockquote) !== null) {
    const range = $from.blockRange($to, (n) => n.type === blockquote);
    const target = range && liftTarget(range);
    if (!range || target === null) return false;
    dispatch?.(state.tr.lift(range, target).scrollIntoView());
    return true;
  }
  const range = $from.blockRange($to, (n) => n.type === doc);
  if (!range) return false;
  const tr = state.tr.wrap(range, [{ type: blockquote }]);
  joinAround(tr, range.start, blockquote);
  dispatch?.(tr.scrollIntoView());
  return true;
};

function list(type: NodeType): Command {
  return (state, dispatch) => {
    const { $from, to } = state.selection;
    const { bullet_list, ordered_list, list_item } = schema.nodes;
    const depth = depthOf($from, to, bullet_list, ordered_list);
    if (depth !== null && $from.node(depth).type === type) return liftListItem(list_item)(state, dispatch);
    let made: Transaction | null = null;
    if (depth !== null) made = state.tr.setNodeMarkup($from.before(depth), type);
    else wrapInList(type)(state, (tr) => (made = tr));
    const tr = made as Transaction | null;
    if (!tr) return false;
    const $at = tr.selection.$from;
    for (let d = $at.depth; d > 0; d--) {
      if ($at.node(d).type !== type) continue;
      joinAround(tr, $at.before(d), type);
      break;
    }
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

/** A mention or a file as text in a code block */
const codeLeaf = (node: PMNode) =>
  node.type === schema.nodes.mention
    ? `@${node.attrs.label as string}`
    : `${node.attrs.embed ? '!' : ''}[[${node.attrs.path as string}${node.attrs.alias ? `|${node.attrs.alias as string}` : ''}]]`;

/** The lines a block becomes in a code block: its text, with the markers of lists and quotes */
function codeLines(node: PMNode): string[] {
  if (node.isTextblock) return node.textBetween(0, node.content.size, undefined, codeLeaf).split('\n');
  const out: string[] = [];
  node.forEach((child, _offset, index) => {
    const lines = codeLines(child);
    if (node.type === schema.nodes.blockquote) out.push(...lines.map((l) => `> ${l}`));
    else if (node.type === schema.nodes.list_item) out.push(...lines);
    else {
      const marker = node.type === schema.nodes.ordered_list ? `${(node.attrs.order as number) + index}. ` : '- ';
      out.push(...lines.map((l, i) => (i === 0 ? marker : ' '.repeat(marker.length)) + l));
    }
  });
  return out;
}

const codeBlock: Command = (state, dispatch) => {
  const { $from, $to, $anchor, $head } = state.selection;
  const { code_block, paragraph, doc, blockquote } = schema.nodes;
  const text = (s: string) => (s ? [schema.text(s)] : []);
  if ($from.parent.type === code_block && $from.sameParent($to)) {
    // back to lines
    const start = $from.before();
    const lines = $from.parent.textContent.split('\n');
    const tr = state.tr.replaceWith(start, $from.after(), lines.map((l) => paragraph.create(null, text(l))));
    const place = (offset: number) => {
      let pos = start + 1;
      let rest = offset;
      for (let i = 0; i < lines.length - 1 && rest > lines[i].length; i++) {
        rest -= lines[i].length + 1;
        pos += lines[i].length + 2;
      }
      return pos + rest;
    };
    tr.setSelection(TextSelection.create(tr.doc, place($anchor.parentOffset), place($head.parentOffset)));
    dispatch?.(tr.scrollIntoView());
    return true;
  }
  const range = $from.blockRange($to, (n) => n.type === doc || n.type === blockquote);
  if (!range) return false;
  const blocks: PMNode[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) blocks.push(range.parent.child(i));
  const code = blocks.flatMap(codeLines).join('\n');
  // Where a position of lines lands in the code; after anything else (a list) the cursor goes to the end
  const offsetOf = (pos: number) => {
    if (!blocks.every((b) => b.type === paragraph)) return code.length;
    let offset = 0;
    let at = range.start;
    for (const block of blocks) {
      if (pos < at + block.nodeSize) return offset + block.textBetween(0, Math.max(0, pos - at - 1), undefined, codeLeaf).length;
      offset += codeLines(block).join('\n').length + 1;
      at += block.nodeSize;
    }
    return code.length;
  };
  const tr = state.tr.replaceWith(range.start, range.end, code_block.create({ lang: '' }, text(code)));
  tr.setSelection(TextSelection.create(tr.doc, range.start + 1 + offsetOf($anchor.pos), range.start + 1 + offsetOf($head.pos)));
  dispatch?.(tr.scrollIntoView());
  return true;
};
