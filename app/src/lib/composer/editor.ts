// The rich composer's editing: keys, typing shortcuts (`**x**`, `- `, `> `, ```), and what Enter does.
// The component (components/RichInput.svelte) puts these on its view; they do not touch the DOM themselves.
import { baseKeymap, chainCommands, liftEmptyBlock, newlineInCode, splitBlock, toggleMark } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { InputRule, inputRules, textblockTypeInputRule, undoInputRule, wrappingInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import type { MarkType, Node as PMNode } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem } from 'prosemirror-schema-list';
import { EditorState, TextSelection, type Command, type Plugin } from 'prosemirror-state';
import { schema } from './schema';

/**
 * `**x**` and the like turn into the format as the closing mark is typed.
 * open and close are the delimiters, notBefore the characters that may not come just before the opening one
 */
function markRule(open: string, close: string, notBefore: string, type: MarkType, innerRe = `[^${esc(close[0])}\\s](?:[^${esc(close[0])}]*[^${esc(close[0])}\\s])?`): InputRule {
  const re = new RegExp(`(^|[^${notBefore}\\\\])${esc(open)}(${innerRe})${esc(close)}$`, 'u');
  return new InputRule(re, (state, match, start, end) => {
    const inner = match[2];
    const openFrom = start + match[1].length;
    const innerFrom = openFrom + open.length;
    const innerTo = innerFrom + inner.length;
    // A mention or a file in the middle counts as one character, as in the document
    if (innerTo > end || state.doc.textBetween(innerFrom, innerTo, undefined, '￼') !== inner) return null;
    const tr = state.tr;
    // The last character of the closing mark is the one being typed: it never reaches the document
    tr.delete(innerTo, end);
    tr.addMark(innerFrom, innerTo, type.create());
    tr.delete(openFrom, innerFrom);
    tr.removeStoredMark(type);
    return tr;
  });
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function typingRules(): Plugin {
  const m = schema.marks;
  return inputRules({
    rules: [
      wrappingInputRule(/^\s*([-+*])\s$/, schema.nodes.bullet_list),
      wrappingInputRule(
        /^(\d{1,9})[.)]\s$/,
        schema.nodes.ordered_list,
        (match) => ({ order: Number(match[1]) }),
        (match, node) => node.childCount + (node.attrs.order as number) === Number(match[1]),
      ),
      wrappingInputRule(/^\s*>\s$/, schema.nodes.blockquote),
      textblockTypeInputRule(/^```([A-Za-z0-9_+-]*)\s$/, schema.nodes.code_block, (match) => ({ lang: match[1] })),
      markRule('**', '**', '*', m.bold),
      markRule('__', '__', '_\\p{L}\\p{N}', m.underline),
      markRule('~~', '~~', '~', m.strike),
      markRule('==', '==', '=', m.highlight),
      markRule('*', '*', '*', m.italic),
      markRule('_', '_', '_\\p{L}\\p{N}', m.italic),
      markRule('`', '`', '`', m.code, '[^`]+'),
    ],
  });
}

/** A line that is only ```lang turns into a code block when Enter is pressed at its end */
const fenceLine: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parent.type !== schema.nodes.paragraph || $from.parentOffset !== $from.parent.content.size) return false;
  const fence = /^```([A-Za-z0-9_+-]*)$/.exec($from.parent.textContent);
  if (!fence) return false;
  if (dispatch) {
    const tr = state.tr.delete($from.start(), $from.end());
    tr.setBlockType($from.start(), $from.start(), schema.nodes.code_block, { lang: fence[1] });
    dispatch(tr.scrollIntoView());
  }
  return true;
};

/** Enter on the empty last line of a code block leaves the block (the empty line goes). An empty block turns back into a line */
const leaveCode: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.type.spec.code || $from.parentOffset !== $from.parent.content.size) return false;
  const text = $from.parent.textContent;
  if (text !== '' && !text.endsWith('\n')) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  if (text === '') {
    tr.setBlockType($from.pos, $from.pos, schema.nodes.paragraph);
  } else {
    const after = $from.after();
    tr.delete($from.pos - 1, $from.pos);
    const at = tr.mapping.map(after);
    tr.insert(at, schema.nodes.paragraph.create());
    tr.setSelection(TextSelection.create(tr.doc, at + 1));
  }
  dispatch(tr.scrollIntoView());
  return true;
};

/** A new line: in a code block, a list item, a quote or a plain line */
export const newline: Command = chainCommands(
  leaveCode,
  fenceLine,
  newlineInCode,
  splitListItem(schema.nodes.list_item),
  liftEmptyBlock,
  splitBlock,
);

const inList: Command = (state) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === schema.nodes.list_item) return true;
  return false;
};

export function keys(): Plugin[] {
  const m = schema.marks;
  return [
    keymap({
      'Mod-z': undo,
      'Mod-y': redo,
      'Shift-Mod-z': redo,
      'Mod-b': toggleMark(m.bold),
      'Mod-i': toggleMark(m.italic),
      'Mod-u': toggleMark(m.underline),
      'Mod-e': toggleMark(m.code),
      'Shift-Mod-x': toggleMark(m.strike),
      Backspace: undoInputRule,
      // Tab moves focus as usual, except in a list, where it nests the item
      Tab: (state, dispatch) => inList(state) && sinkListItem(schema.nodes.list_item)(state, dispatch),
      'Shift-Tab': (state, dispatch) => inList(state) && liftListItem(schema.nodes.list_item)(state, dispatch),
    }),
    keymap(baseKeymap),
  ];
}

export function editorState(doc: PMNode, extra: Plugin[] = []): EditorState {
  return EditorState.create({ doc, plugins: [...extra, history(), typingRules(), ...keys()] });
}

/** True when the document has nothing in it (one empty line) */
export function isEmptyDoc(doc: PMNode): boolean {
  return doc.childCount === 1 && doc.firstChild!.type === schema.nodes.paragraph && doc.firstChild!.content.size === 0;
}

/**
 * The text of the cursor's line, for suggestions (`@al`, `:smi`, `/cmd`).
 * Lines after the first start with a newline, so a command only matches on the first line.
 * A mention or a file counts as one character, as positions do. base turns an offset in text into a position
 */
export function lineAtCursor(state: EditorState): { text: string; caret: number; base: number } | null {
  const { $from, empty } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const first = $from.depth === 1 && $from.index(0) === 0;
  const prefix = first ? '' : '\n';
  const before = prefix + $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const after = $from.parent.textBetween($from.parentOffset, $from.parent.content.size, undefined, '￼');
  return { text: before + after, caret: before.length, base: $from.start() - prefix.length };
}

/** Puts the cursor at pos (kept inside the document) */
export function caretAt(doc: PMNode, pos: number): TextSelection {
  return TextSelection.create(doc, Math.max(0, Math.min(pos, doc.content.size)));
}
