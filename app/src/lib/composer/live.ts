// The rich composer draws inline formats (`**bold**`, `_italic_`, `` `code` `` ...) over the text it keeps as typed.
// The symbols stay in the document: a line shows them while the cursor is on it and hides them otherwise
// (the same idea as a live preview). Nothing here changes the document, so typing, IME composition and
// Android's keyboard never depend on a typing shortcut firing.
import type { Node as PMNode } from 'prosemirror-model';
import { Plugin, TextSelection, type Command, type EditorState } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';

export type Format = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'code';
/** A format in a line's text: the offsets of its opening and closing symbols ([from, to) each) */
export type Span = { format: Format; open: [number, number]; close: [number, number] };
export type Parsed = { spans: Span[]; /** offsets of the backslash of each `\*`-like escape */ escapes: number[] };

/** Stands for an escaped character or a code span's inside (nothing can start there) */
const MASK = '\u0000';
/** Stands for a symbol that is already taken */
const TAKEN = '\u0001';

const WORD = '_\\p{L}\\p{N}';

/** A symbol d (a regular expression) of dLen characters, closed by the same one. notBefore / notAfter: characters that may not touch it, edge: the ones that may not touch it inside */
function rule(format: Format, d: string, dLen: number, notBefore: string, notAfter: string, edge: string) {
  return { format, dLen, re: new RegExp(`(?<![${notBefore}])${d}(?![\\s${edge}])(.+?)(?<![\\s${edge}])${d}(?![${notAfter}])`, 'gu') };
}

// The same conditions as the writer's (lib/composer/markdown.ts): a symbol opens before a non-space and closes after one,
// `_` stays away from words (snake_case is text), and the same character on both sides reads as a longer symbol
const RULES = [
  rule('bold', '\\*\\*', 2, '*', '*', '*'),
  rule('underline', '__', 2, WORD, WORD, '_'),
  rule('strike', '~~', 2, '~', '~', '~'),
  rule('highlight', '==', 2, '=', '=', '='),
  rule('italic', '\\*', 1, '*', '*', '*'),
  rule('italic', '_', 1, WORD, WORD, '_'),
];

/** Finds the formats in a line's text. A mention or a file counts as one character (any character that is not a symbol) */
export function parseInline(text: string): Parsed {
  const escapes: number[] = [];
  const spans: Span[] = [];
  const chars = text.split(''); // UTF-16 units, so that offsets are the document's
  // Escapes and code spans first: what is inside them is plain text
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '\\' && i + 1 < chars.length && /[!-/:-@[-`{-~]/.test(chars[i + 1])) {
      escapes.push(i);
      chars[i] = MASK;
      chars[i + 1] = MASK;
      i++;
    } else if (chars[i] === '`') {
      const end = chars.indexOf('`', i + 1);
      if (end > i + 1) {
        spans.push({ format: 'code', open: [i, i + 1], close: [end, end + 1] });
        for (let k = i; k <= end; k++) chars[k] = MASK;
        i = end;
      }
    }
  }
  let masked = chars.join('');
  for (const { format, dLen, re } of RULES) {
    const found: Span[] = [];
    for (const m of masked.matchAll(re)) {
      const at = m.index;
      const inner = m[1].length;
      found.push({ format, open: [at, at + dLen], close: [at + dLen + inner, at + 2 * dLen + inner] });
    }
    for (const s of found) masked = take(take(masked, s.open), s.close);
    spans.push(...found);
  }
  spans.sort((a, b) => a.open[0] - b.open[0]);
  return { spans, escapes };
}

function take(s: string, [from, to]: [number, number]): string {
  return s.slice(0, from) + TAKEN.repeat(to - from) + s.slice(to);
}

const cache = new WeakMap<PMNode, Parsed>();

function parsedOf(block: PMNode): Parsed {
  let p = cache.get(block);
  if (!p) {
    p = parseInline(block.textBetween(0, block.content.size, undefined, '\uFFFC'));
    cache.set(block, p);
  }
  return p;
}

/** The decorations for the document: the formats, the symbols (hidden unless their line is active) and the active lines */
export function decorate(state: EditorState): DecorationSet {
  const { from, to } = state.selection;
  const decos: Decoration[] = [];
  state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    const base = pos + 1;
    if (from <= pos + node.nodeSize && to >= pos) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: 'md-active' }));
    const { spans, escapes } = parsedOf(node);
    for (const s of spans) {
      if (s.close[0] > s.open[1]) decos.push(Decoration.inline(base + s.open[1], base + s.close[0], { class: `md-${s.format}` }));
      decos.push(Decoration.inline(base + s.open[0], base + s.open[1], { class: 'md-mark' }));
      decos.push(Decoration.inline(base + s.close[0], base + s.close[1], { class: 'md-mark' }));
    }
    for (const e of escapes) decos.push(Decoration.inline(base + e, base + e + 1, { class: 'md-mark' }));
    return false;
  });
  return DecorationSet.create(state.doc, decos);
}

export function livePreview(): Plugin {
  return new Plugin({ props: { decorations: decorate } });
}

/**
 * Writes or removes the symbols around the selection (Ctrl+B and the like).
 * An empty selection gets a pair with the cursor between them. Symbols just outside the selection, or just inside it, are removed
 */
export function toggleSymbol(open: string, close = open): Command {
  return (state, dispatch) => {
    const { $from, $to, from, to, empty } = state.selection;
    if (!$from.parent.isTextblock || $from.parent.type.spec.code || !$from.sameParent($to)) return false;
    if (!dispatch) return true;
    const tr = state.tr;
    const before = state.doc.textBetween(Math.max($from.start(), from - open.length), from);
    const after = state.doc.textBetween(to, Math.min($to.end(), to + close.length));
    const inside = state.doc.textBetween(from, to);
    if (!empty && before === open && after === close) {
      tr.delete(to, to + close.length).delete(from - open.length, from);
    } else if (!empty && inside.length >= open.length + close.length && inside.startsWith(open) && inside.endsWith(close)) {
      tr.delete(to - close.length, to).delete(from, from + open.length);
    } else {
      tr.insertText(close, to).insertText(open, from);
      tr.setSelection(TextSelection.create(tr.doc, from + open.length, to + open.length));
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}
