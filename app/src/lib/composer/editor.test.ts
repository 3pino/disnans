// @vitest-environment jsdom
// Typing in the rich composer: shortcuts as they are typed, and what Enter does
import { afterEach, describe, expect, it } from 'vitest';
import { EditorView } from 'prosemirror-view';
import { TextSelection } from 'prosemirror-state';
import { editorState, isEmptyDoc, lineAtCursor, newline } from './editor';
import { bodyFromDoc, docFromText } from './markdown';
import { schema } from './schema';

let view: EditorView | undefined;
afterEach(() => {
  view?.destroy();
  view = undefined;
});

function editor(text = ''): EditorView {
  const host = document.createElement('div');
  document.body.append(host);
  const state = editorState(docFromText(text));
  view = new EditorView(host, { state: state.apply(state.tr.setSelection(TextSelection.atEnd(state.doc))) });
  return view;
}

/** Types characters one at a time, as a keyboard would (typing shortcuts run per character) */
function type(v: EditorView, text: string): void {
  for (const ch of text) {
    const { from, to } = v.state.selection;
    const handled = v.someProp('handleTextInput', (f) => f(v, from, to, ch, () => v.state.tr.insertText(ch, from, to)));
    if (!handled) v.dispatch(v.state.tr.insertText(ch, from, to));
  }
}

function enter(v: EditorView): void {
  newline(v.state, v.dispatch, v);
}

const body = (v: EditorView) => bodyFromDoc(v.state.doc);

describe('typing shortcuts', () => {
  it('keeps the symbols of **x** and the like in the text', () => {
    const v = editor();
    type(v, 'a **b** _c_ ~~d~~ ==e== `f` __g__ *h*');
    expect(v.state.doc.textContent).toBe('a **b** _c_ ~~d~~ ==e== `f` __g__ *h*');
    expect(body(v)).toBe('a **b** _c_ ~~d~~ ==e== `f` __g__ *h*');
  });

  it('wraps the selection with Mod-b and takes it off again', () => {
    const v = editor('ab');
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, 1, 3)));
    const key = () => v.someProp('handleKeyDown', (f) => f(v, new KeyboardEvent('keydown', { key: 'b', ctrlKey: true })));
    key();
    expect(body(v)).toBe('**ab**');
    key();
    expect(body(v)).toBe('ab');
  });

  it('starts lists, quotes and code blocks at the start of a line', () => {
    let v = editor();
    type(v, '- a');
    expect(v.state.doc.firstChild!.type).toBe(schema.nodes.bullet_list);
    view?.destroy();
    v = editor();
    type(v, '3. a');
    expect(v.state.doc.firstChild!.type).toBe(schema.nodes.ordered_list);
    expect(body(v)).toBe('3. a');
    view?.destroy();
    v = editor();
    type(v, '> a');
    expect(body(v)).toBe('> a');
    view?.destroy();
    v = editor();
    type(v, '```ts x');
    expect(v.state.doc.firstChild!.type).toBe(schema.nodes.code_block);
    expect(body(v)).toBe('```ts\nx\n```');
  });
});

describe('Enter', () => {
  it('makes a new line, keeping empty lines', () => {
    const v = editor('a');
    enter(v);
    enter(v);
    type(v, 'b');
    expect(body(v)).toBe('a\n\nb');
  });

  it('continues a list and leaves it on an empty item', () => {
    const v = editor();
    type(v, '- a');
    enter(v);
    type(v, 'b');
    enter(v);
    enter(v);
    type(v, 'c');
    expect(body(v)).toBe('- a\n- b\nc');
  });

  it('turns a ``` line into a code block and leaves it after an empty last line', () => {
    const v = editor('```js');
    enter(v);
    type(v, 'x');
    enter(v);
    type(v, 'y');
    enter(v);
    enter(v);
    type(v, 'z');
    expect(body(v)).toBe('```js\nx\ny\n```\nz');
  });

  it('leaves a quote on an empty line', () => {
    const v = editor();
    type(v, '> a');
    enter(v);
    enter(v);
    type(v, 'b');
    expect(body(v)).toBe('> a\nb');
  });
});

describe('lineAtCursor', () => {
  it('gives the line, and starts lines after the first with a newline', () => {
    const v = editor('a\n@an');
    const line = lineAtCursor(v.state)!;
    expect(line.text).toBe('\n@an');
    expect(line.caret).toBe(4);
    expect(v.state.doc.textBetween(line.base + 1, line.base + 4)).toBe('@an');
  });

  it('is empty-aware', () => {
    expect(isEmptyDoc(docFromText(''))).toBe(true);
    expect(isEmptyDoc(docFromText('x'))).toBe(false);
  });
});
