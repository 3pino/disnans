// A press of a format button: on a line (both inputs), on the plain input's text and on the rich input's document.
// In the strings, `|` is the cursor and «…» the selection.
import { closeHistory, undo } from 'prosemirror-history';
import { TextSelection, type EditorState } from 'prosemirror-state';
import { describe, expect, it } from 'vitest';
import { editorState } from './editor';
import { applyFormat, editLine, formatText, scriptAt, type ComposerFormat, type InlineFormat } from './format';
import { bodyFromDoc, docFromText } from './markdown';
import { schema } from './schema';

function read(marked: string): { text: string; from: number; to: number } {
  const cursor = marked.indexOf('|');
  if (cursor >= 0) return { text: marked.replace('|', ''), from: cursor, to: cursor };
  const from = marked.indexOf('«');
  const to = marked.indexOf('»') - 1;
  return { text: marked.replace('«', '').replace('»', ''), from, to };
}

const show = (text: string, from: number, to: number) =>
  from === to ? `${text.slice(0, from)}|${text.slice(from)}` : `${text.slice(0, from)}«${text.slice(from, to)}»${text.slice(to)}`;

function line(marked: string, format: InlineFormat): string {
  const { text, from, to } = read(marked);
  const edit = editLine(text, from, to, format);
  let out = text;
  for (const c of [...edit.changes].reverse()) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return show(out, edit.from, edit.to);
}

function plain(marked: string, format: ComposerFormat): string | null {
  const { text, from, to } = read(marked);
  const edit = formatText(text, from, to, format);
  if (!edit) return null;
  return show(text.slice(0, edit.from) + edit.insert + text.slice(edit.to), edit.selectionStart, edit.selectionEnd);
}

describe('an inline format on a selection', () => {
  it.each([
    ['«abc»', 'bold', '**«abc»**'],
    ['これは«重要»です', 'bold', 'これは**«重要»**です'],
    ['これは«重要»です', 'italic', 'これは*«重要»*です'],
    ['«abc»', 'strike', '~~«abc»~~'],
    ['«abc»', 'highlight', '==«abc»=='],
    ['«abc»', 'code', '`«abc»`'],
    // spaces at the edges stay outside
    ['a« bc »d', 'bold', 'a **«bc»** d'],
    ['«x»', 'bold', '**«x»**'],
    // over another format
    ['**«重要»**', 'italic', '**_«重要»_**'],
    ['*«重要»*', 'bold', '**_«重要»_**'],
    ['~~«x»~~', 'bold', '~~**«x»**~~'],
    ['`«x»`', 'bold', '**«`x`»**'],
    ['**a«b»**', 'code', '**a`«b»`**'],
    ['«**a** and **b**»', 'italic', '_«**a** and **b**»_'],
  ] as const)('%s %s', (before, format, after) => {
    expect(line(before, format)).toBe(after);
  });

  it.each([
    ['**«abc»**', 'bold', '«abc»'],
    ['«**abc**»', 'bold', '«abc»'],
    ['x **a«b»c** y', 'bold', 'x a«b»c y'],
    ['これは*«重要»*です', 'italic', 'これは«重要»です'],
    ['_«x»_', 'italic', '«x»'],
    ['**_«重要»_**', 'italic', '**«重要»**'],
    // without the bold, `_` next to a word would not be read
    ['これは**_«重要»_**です', 'bold', 'これは*«重要»*です'],
    ['~~«x»~~', 'strike', '«x»'],
    ['==«x»==', 'highlight', '«x»'],
    ['`«x»`', 'code', '«x»'],
    ['«~~**x**~~»', 'bold', '~~«x»~~'],
  ] as const)('takes it off: %s %s', (before, format, after) => {
    expect(line(before, format)).toBe(after);
  });

  it('goes on as one with the same format beside it', () => {
    expect(line('**ab**«cd»', 'bold')).toBe('**ab«cd»**');
    expect(line('«ab»**cd**', 'bold')).toBe('**«ab»cd**');
    expect(line('*ab*«cd»', 'italic')).toBe('*ab«cd»*');
    expect(line('«**a** and **b**»', 'bold')).toBe('**«a and b»**');
  });

  it('keeps a symbol read next to another format', () => {
    // `***` would not be read
    expect(line('*重要*«。»', 'bold')).toBe('_重要_**«。»**');
    expect(line('_重要_**«。»**', 'bold')).toBe('_重要_«。»');
    // next to a word the italic goes back to `*`, with the tag too
    expect(line('_ab_<b>«cい»</b>', 'bold')).toBe('*ab*«cい»');
    expect(line('`a` «。»', 'bold')).toBe('`a` **«。»**');
    // only a symbol and spaces before the text
    expect(line('`a«` 。»', 'bold')).toBe('`a` **«。»**');
  });

  it('writes a tag where no symbol would be read, and takes it off again', () => {
    expect(line('これは**重要な«点»**です', 'italic')).toBe('これは**重要な<i>«点»</i>**です');
    expect(line('これは**重要な<i>«点»</i>**です', 'italic')).toBe('これは**重要な«点»**です');
  });

  it('leaves code with a backtick in it as it is', () => {
    expect(line('«a`b»', 'code')).toBe('«a`b»');
  });
});

describe('an inline format at the cursor', () => {
  it.each([
    ['bold', '**|**'],
    ['italic', '*|*'],
    ['strike', '~~|~~'],
    ['highlight', '==|=='],
    ['code', '`|`'],
  ] as const)('%s puts a pair and the next press takes it away', (format, pair) => {
    expect(line('a |', format)).toBe(`a ${pair}`);
    expect(line(`a ${pair}`, format)).toBe('a |');
  });

  it('leaves the format at the end of what was typed, and goes back into it', () => {
    expect(line('**abc|**', 'bold')).toBe('**abc**|');
    expect(line('**abc**|', 'bold')).toBe('**abc|**');
    expect(line('|**abc**', 'bold')).toBe('**|abc**');
    expect(line('**|abc**', 'bold')).toBe('|**abc**');
    // a space typed before leaving goes outside
    expect(line('**abc |**', 'bold')).toBe('**abc** |');
    expect(line('これは*重要|*', 'italic')).toBe('これは*重要*|');
  });

  it('takes the format off in the middle of it', () => {
    expect(line('**a|bc**', 'bold')).toBe('a|bc');
  });

  it('puts bold and italic together in either order', () => {
    expect(line('**|**', 'italic')).toBe('**_|_**');
    expect(line('*|*', 'bold')).toBe('**_|_**');
    expect(line('**_|_**', 'italic')).toBe('**|**');
    expect(line('**_|_**', 'bold')).toBe('_|_');
  });

  it('puts the pair around code, where nothing is a format', () => {
    expect(line('`a|b`', 'bold')).toBe('**`a|b`**');
    expect(line('**`a|b`**', 'bold')).toBe('`a|b`');
  });

  it('writes a tag after an italic next to a word, which `**` cannot follow', () => {
    expect(line('これは*重要*|', 'bold')).toBe('これは*重要*<b>|</b>');
    expect(line('これは*重要*<b>|</b>', 'bold')).toBe('これは*重要*|');
  });
});

describe('superscript and subscript as tags', () => {
  it.each([
    ['x«2»', 'sup', 'x<sup>«2»</sup>'],
    ['H«2»O', 'sub', 'H<sub>«2»</sub>O'],
    ['x<sup>«2»</sup>', 'sup', 'x«2»'],
    ['x«<sup>2</sup>»', 'sup', 'x«2»'],
    ['x<sup>a«b»c</sup>', 'sup', 'xa«b»c'],
    // one takes the other's place
    ['x<sup>«2»</sup>', 'sub', 'x<sub>«2»</sub>'],
    ['x<sup>a«b»c</sup>', 'sub', 'x<sub>a«b»c</sub>'],
    ['«a<sup>1</sup>b»', 'sub', '<sub>«a1b»</sub>'],
    // inside the symbols of another format
    ['**«重要»**', 'sup', '**<sup>«重要»</sup>**'],
    ['**<sup>«重要»</sup>**', 'bold', '<sup>«重要»</sup>'],
    ['a**«b»**c', 'sub', 'a**<sub>«b»</sub>**c'],
    // a format that the selection only cuts into is taken whole
    ['**a«b**c»', 'sup', '<sup>«**ab**c»</sup>'],
    ['`«x»`', 'sup', '<sup>«`x`»</sup>'],
    // it goes on as one with the same beside it
    ['<sup>a</sup>«b»', 'sup', '<sup>a«b»</sup>'],
    // at the cursor
    ['x|', 'sup', 'x<sup>|</sup>'],
    ['x<sup>|</sup>', 'sup', 'x|'],
    ['x<sup>|</sup>', 'sub', 'x<sub>|</sub>'],
    ['x<sup>2|</sup>', 'sup', 'x<sup>2</sup>|'],
    ['x<sup>2</sup>|', 'sup', 'x<sup>2|</sup>'],
    ['x<sup>|2</sup>', 'sup', 'x|<sup>2</sup>'],
    ['x<sup>2|3</sup>', 'sup', 'x2|3'],
    ['x<sup>2|3</sup>', 'sub', 'x<sub>2|3</sub>'],
    ['x<sup>2|</sup>', 'sub', 'x<sup>2</sup><sub>|</sub>'],
    ['`a|b`', 'sup', '<sup>`a|b`</sup>'],
    // inside code a tag is text
    ['`<sup>`«x»', 'sup', '`<sup>`<sup>«x»</sup>'],
  ] as const)('%s %s', (before, format, after) => {
    expect(line(before, format)).toBe(after);
  });

  it('goes on the selected lines of the plain input', () => {
    expect(plain('«a\nb»', 'sup')).toBe('<sup>«a</sup>\n<sup>b»</sup>');
    expect(plain('<sup>«a</sup>\n<sup>b»</sup>', 'sup')).toBe('«a\nb»');
  });
});

describe('the plain input', () => {
  it('formats each selected line, after its markers', () => {
    expect(plain('«a\nb»', 'bold')).toBe('**«a**\n**b»**');
    expect(plain('**«a**\n**b»**', 'bold')).toBe('«a\nb»');
    expect(plain('- «item»', 'bold')).toBe('- **«item»**');
    expect(plain('«> item»', 'strike')).toBe('> ~~«item»~~');
    expect(plain('a |', 'bold')).toBe('a **|**');
  });

  it('leaves code blocks alone', () => {
    expect(plain('```\n«x»\n```', 'bold')).toBeNull();
  });

  it('puts and takes a quote', () => {
    expect(plain('a|', 'quote')).toBe('> a|');
    expect(plain('> a|', 'quote')).toBe('a|');
    expect(plain('|', 'quote')).toBe('> |');
  });

  it('puts, changes and takes a list', () => {
    expect(plain('«a\nb»', 'bulletList')).toBe('- «a\n- b»');
    expect(plain('- «a\n- b»', 'orderedList')).toBe('1. «a\n2. b»');
    expect(plain('1. «a\n2. b»', 'orderedList')).toBe('«a\nb»');
    expect(plain('1. x\n|', 'orderedList')).toBe('1. x\n2. |');
    expect(plain('> a|', 'bulletList')).toBe('> - a|');
  });

  it('puts and takes a code block', () => {
    expect(plain('a|', 'codeBlock')).toBe('```\na|\n```');
    expect(plain('```\na|\n```', 'codeBlock')).toBe('a|');
  });
});

/** A state of the rich input with the selection from..to of the lines' text (lines joined with \n) */
function rich(marked: string): EditorState {
  const { text, from, to } = read(marked);
  const state = editorState(docFromText(text));
  // every line is a paragraph: a position counts one for the start of the first, and two for each line break
  const pos = (offset: number) => offset + text.slice(0, offset).split('\n').length;
  return state.apply(state.tr.setSelection(TextSelection.create(state.doc, pos(from), pos(to))));
}

function press(state: EditorState, format: ComposerFormat): EditorState {
  let next = state;
  applyFormat(format)(state, (tr) => (next = state.apply(closeHistory(tr))));
  return next;
}

const body = (state: EditorState) => bodyFromDoc(state.doc);
const selected = (state: EditorState) => state.doc.textBetween(state.selection.from, state.selection.to, '\n');

describe('the rich input', () => {
  it('puts a format on the selection, keeps it selected, and takes it off again', () => {
    let state = press(rich('これは«重要»です'), 'bold');
    expect(body(state)).toBe('これは**重要**です');
    expect(selected(state)).toBe('重要');
    state = press(state, 'bold');
    expect(body(state)).toBe('これは重要です');
    expect(selected(state)).toBe('重要');
  });

  it('is taken back by one undo, apart from the typing before it', () => {
    let state = rich('a|');
    state = state.apply(state.tr.insertText('b'));
    state = press(state, 'bold');
    expect(body(state)).toBe('ab****');
    undo(state, (tr) => (state = state.apply(tr)));
    expect(body(state)).toBe('ab');
  });

  it('formats each selected line', () => {
    const state = press(rich('«ab\ncd»'), 'strike');
    expect(body(state)).toBe('~~ab~~\n~~cd~~');
    expect(body(press(state, 'strike'))).toBe('ab\ncd');
  });

  it('shows superscript and subscript as they will look, and takes them off', () => {
    let state = press(rich('x«2»です'), 'sup');
    expect(body(state)).toBe('x<sup>2</sup>です');
    expect(selected(state)).toBe('2');
    expect(scriptAt(state)).toBe('sup');
    state = press(state, 'sub');
    expect(body(state)).toBe('x<sub>2</sub>です');
    expect(scriptAt(state)).toBe('sub');
    state = press(state, 'sub');
    expect(body(state)).toBe('x2です');
    expect(scriptAt(state)).toBeNull();
    undo(state, (tr) => (state = state.apply(tr)));
    expect(body(state)).toBe('x<sub>2</sub>です');
  });

  it('keeps the symbols of another format outside superscript', () => {
    expect(body(press(rich('**«重要»**'), 'sup'))).toBe('**<sup>重要</sup>**');
    expect(body(press(rich('«**重要**»'), 'sup'))).toBe('**<sup>重要</sup>**');
    expect(body(press(rich('**a«b**c»'), 'sup'))).toBe('<sup>**ab**c</sup>');
  });

  it('turns superscript on and off at the cursor, for what is typed next', () => {
    const type = (state: EditorState, text: string) => state.apply(state.tr.insertText(text, state.selection.from, state.selection.to));
    let state = press(rich('x|'), 'sup');
    expect(body(state)).toBe('x');
    expect(scriptAt(state)).toBe('sup');
    state = type(state, '2');
    expect(body(state)).toBe('x<sup>2</sup>');
    expect(scriptAt(state)).toBe('sup');
    state = press(state, 'sup');
    expect(scriptAt(state)).toBeNull();
    state = type(state, '。');
    expect(body(state)).toBe('x<sup>2</sup>。');
    // pressed twice with nothing typed: nothing is left
    state = press(press(state, 'sub'), 'sub');
    expect(scriptAt(state)).toBeNull();
    expect(body(type(state, 'a'))).toBe('x<sup>2</sup>。a');
  });

  it('takes superscript off, or changes it, in the middle of it', () => {
    const inside = () => {
      const state = press(rich('x«23»'), 'sup');
      return state.apply(state.tr.setSelection(TextSelection.create(state.doc, 3)));
    };
    expect(body(press(inside(), 'sup'))).toBe('x23');
    expect(body(press(inside(), 'sub'))).toBe('x<sub>23</sub>');
  });

  it('keeps a mention whole', () => {
    const doc = schema.node('doc', null, [schema.node('paragraph', null, [schema.node('mention', { id: 'u1', label: 'Ann' })])]);
    let state = editorState(doc);
    state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, 1, 2)));
    expect(body(press(state, 'bold'))).toBe('**<@u1>**');
  });

  it('puts and takes a quote', () => {
    const state = press(rich('a|'), 'quote');
    expect(body(state)).toBe('> a');
    expect(body(press(state, 'quote'))).toBe('a');
  });

  it('puts, changes and takes a list', () => {
    let state = press(rich('«a\nb»'), 'bulletList');
    expect(body(state)).toBe('- a\n- b');
    state = press(state, 'orderedList');
    expect(body(state)).toBe('1. a\n2. b');
    state = press(state, 'orderedList');
    expect(body(state)).toBe('a\nb');
  });

  it('starts a list on an empty line, and goes on with the list right above', () => {
    let state = press(rich('|'), 'bulletList');
    state = state.apply(state.tr.insertText('x'));
    expect(body(state)).toBe('- x');
    let next = rich('a\nb|');
    next = next.apply(next.tr.setSelection(TextSelection.create(next.doc, 2)));
    next = press(next, 'bulletList');
    next = next.apply(next.tr.setSelection(TextSelection.atEnd(next.doc)));
    next = press(next, 'bulletList');
    expect(body(next)).toBe('- a\n- b');
    expect(next.doc.childCount).toBe(1);
  });

  it('puts and takes a code block', () => {
    let state = press(rich('«a\nb»'), 'codeBlock');
    expect(body(state)).toBe('```\na\nb\n```');
    expect(selected(state)).toBe('a\nb');
    state = press(state, 'codeBlock');
    expect(body(state)).toBe('a\nb');
    expect(selected(state)).toBe('a\nb');
  });

  it('does nothing inline inside a code block', () => {
    const state = press(rich('a|'), 'codeBlock');
    expect(applyFormat('bold')(state)).toBe(false);
  });
});
