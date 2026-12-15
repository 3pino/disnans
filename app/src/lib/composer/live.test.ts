import { describe, expect, it } from 'vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { decorate, parseInline } from './live';
import { docFromText } from './markdown';

/** The formats found, as `format:inner` */
function found(text: string): string[] {
  return parseInline(text).spans.map((s) => `${s.format}:${text.slice(s.open[1], s.close[0])}`);
}

describe('parseInline', () => {
  it('finds the formats', () => {
    expect(found('a **b** _c_ ~~d~~ ==e== `f` __g__ *h*')).toEqual(['bold:b', 'italic:c', 'strike:d', 'highlight:e', 'code:f', 'underline:g', 'italic:h']);
  });

  it('nests formats', () => {
    expect(found('**a *b* c**')).toEqual(['bold:a *b* c', 'italic:b']);
    expect(found('**a `b` c**')).toEqual(['bold:a `b` c', 'code:b']);
  });

  it('leaves words with underscores, spaces inside and lone symbols as text', () => {
    expect(found('snake_case_name')).toEqual([]);
    expect(found('__init__')).toEqual(['underline:init']);
    expect(found('a * b * c')).toEqual([]);
    expect(found('2 * 3 and 4 * 5')).toEqual([]);
    expect(found('** x **')).toEqual([]);
    expect(found('end with *')).toEqual([]);
  });

  it('does not look inside code or past an escape', () => {
    expect(found('`**x**`')).toEqual(['code:**x**']);
    expect(found('\\*a\\*')).toEqual([]);
    expect(parseInline('\\*a\\*').escapes).toEqual([0, 3]);
    expect(found('a\\\\**b**')).toEqual(['bold:b']);
  });

  it('counts a mention or a file as one character', () => {
    expect(found('**a\uFFFCb**')).toEqual(['bold:a\uFFFCb']);
  });

  it('does not take a half-typed format', () => {
    expect(found('**b*')).toEqual([]);
    expect(found('**b**')).toEqual(['bold:b']);
  });
});

describe('decorate', () => {
  function at(text: string, pos: number): { marks: number; active: number } {
    const doc = docFromText(text);
    const state = EditorState.create({ doc });
    const s = state.apply(state.tr.setSelection(TextSelection.create(doc, pos)));
    const decos = decorate(s).find();
    return {
      marks: decos.filter((d) => (d as unknown as { type: { attrs: { class?: string } } }).type.attrs.class === 'md-mark').length,
      active: decos.filter((d) => (d as unknown as { type: { attrs: { class?: string } } }).type.attrs.class === 'md-active').length,
    };
  }

  it('marks the symbols, and only the line with the cursor as active', () => {
    const text = '**a**\nb';
    expect(at(text, 2)).toEqual({ marks: 2, active: 1 });
    expect(at(text, 8)).toEqual({ marks: 2, active: 1 });
  });
});
