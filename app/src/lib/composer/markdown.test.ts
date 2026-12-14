// The composer's body ↔ document. The round trip against Rust's parser lives in
// crates/client-core/tests/fixtures/view/markdown_roundtrip.json: this test writes the body for each tree,
// and Rust's view_fixtures.rs reads that body back and expects the same tree.
// After changing the writer, run `UPDATE_ROUNDTRIP=1 npx vitest run src/lib/composer/markdown.test.ts`.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Block } from '../markdown';
import { bodyFromDoc, docFromText, docFromTree, inlineTree } from './markdown';
import { schema } from './schema';

const DIR = fileURLToPath(new URL('../../../../crates/client-core/tests/fixtures/view/', import.meta.url));
type Case = { name: string; input: string; expected: unknown };
const md = JSON.parse(readFileSync(`${DIR}markdown.json`, 'utf8')) as { inline: Case[]; blocks: Case[] };

/** Plain text that must stay text: every character that could start Markdown */
const TEXTS: string[] = [
  'a*b*c',
  '**not bold**',
  'snake_case_name',
  '_not italic_',
  '__init__',
  '~~not strike~~',
  'a ~ b = c',
  '==not mark==',
  '`not code`',
  '[not](link)',
  '[[not file]]',
  '![[not embed]]',
  '<b>not tag</b>',
  '<@notmention>',
  'a < b > c',
  '1 < 2',
  'back\\slash',
  '- not a list',
  '* not a list',
  '+ not a list',
  '1. not a list',
  '2) not a list',
  '> not a quote',
  '```not a fence',
  '  - indented',
  'end with *',
  'mid*dle',
  '日本語_テキスト',
];

function roundtripCases(): { name: string; body: string; expected: Block[] }[] {
  const out: { name: string; body: string; expected: Block[] }[] = [];
  for (const c of md.blocks) {
    const expected = c.expected as Block[];
    out.push({ name: `blocks/${c.name}`, body: bodyFromDoc(docFromTree(expected, (id) => id)), expected });
  }
  for (const c of md.inline) {
    // A line of only spaces is no message (the body is trimmed when it is sent)
    if ((c.expected as unknown[]).length === 0 || c.input.trim() === '') continue;
    const doc = docFromTree([{ type: 'paragraph', lines: [c.expected as never] }], (id) => id);
    // The document keeps formats as a set, so `==**b**==` comes back as `**==b==**`: expect the document's own tree
    const expected: Block[] = [{ type: 'paragraph', lines: [inlineTree(doc.firstChild!)] }];
    out.push({ name: `inline/${c.name}`, body: bodyFromDoc(doc), expected });
  }
  for (const text of TEXTS) {
    out.push({ name: `text/${text}`, body: bodyFromDoc(docFromText(text)), expected: [{ type: 'paragraph', lines: [[{ type: 'text', text }]] }] });
  }
  return out;
}

describe('composer markdown', () => {
  it('keeps the round-trip fixture in step with the writer', () => {
    const file = `${DIR}markdown_roundtrip.json`;
    const cases = roundtripCases();
    const text = JSON.stringify({ cases }, null, 2) + '\n';
    if (process.env.UPDATE_ROUNDTRIP) writeFileSync(file, text);
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('writes formats with their usual marks', () => {
    const p = (...content: ReturnType<typeof schema.text>[]) => schema.node('doc', null, [schema.node('paragraph', null, content)]);
    const m = (name: string) => schema.marks[name].create();
    expect(bodyFromDoc(p(schema.text('a '), schema.text('b', [m('bold')]), schema.text(' c')))).toBe('a **b** c');
    expect(bodyFromDoc(p(schema.text('x', [m('italic')])))).toBe('_x_');
    expect(bodyFromDoc(p(schema.text('ab'), schema.text('c', [m('italic')])))).toBe('ab<i>c</i>');
    expect(bodyFromDoc(p(schema.text('n', [m('code')])))).toBe('`n`');
    expect(bodyFromDoc(p(schema.text('a`b', [m('code')])))).toBe('<code>a`b</code>');
    expect(bodyFromDoc(p(schema.text(' x ', [m('bold')])))).toBe('<b> x </b>');
  });

  it('keeps empty lines and lines with spaces', () => {
    expect(bodyFromDoc(docFromText('a\n\nb'))).toBe('a\n\nb');
    expect(bodyFromDoc(docFromText(''))).toBe('');
  });

  it('writes mentions and files', () => {
    const doc = schema.node('doc', null, [
      schema.node('paragraph', null, [
        schema.node('mention', { id: 'u1', label: 'Ann' }),
        schema.text(' see '),
        schema.node('file_link', { path: 'a/b.png', alias: null, embed: true }),
      ]),
    ]);
    expect(bodyFromDoc(doc)).toBe('<@u1> see ![[a/b.png]]');
  });
});

describe('commandText', () => {
  it('gives a command line as typed', async () => {
    const { commandText } = await import('./markdown');
    expect(commandText(docFromText('/remind 1h *x*'))).toBe('/remind 1h *x*');
    expect(commandText(docFromText('hi /x'))).toBeNull();
    expect(commandText(docFromText('/a\nb'))).toBeNull();
  });
});
