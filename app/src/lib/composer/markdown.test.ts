// The composer's body ↔ document. The round trip against Rust's parser lives in
// crates/client-core/tests/fixtures/view/markdown_roundtrip.json: this test writes the body for each tree,
// and Rust's view_fixtures.rs reads that body back and expects the same tree.
// After changing the writer, run `UPDATE_ROUNDTRIP=1 npx vitest run src/lib/composer/markdown.test.ts`.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Block, Inline } from '../markdown';
import { bodyFromDoc, docFromText, docFromTree } from './markdown';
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
    const expected: Block[] = [{ type: 'paragraph', lines: [c.expected as never] }];
    out.push({ name: `inline/${c.name}`, body: bodyFromDoc(docFromTree(expected, (id) => id)), expected });
  }
  // The document keeps symbols as text, so text that must stay text is written with its escapes when it comes from a tree
  for (const text of TEXTS) {
    const expected: Block[] = [{ type: 'paragraph', lines: [[{ type: 'text', text }]] }];
    out.push({ name: `text/${text}`, body: bodyFromDoc(docFromTree(expected, (id) => id)), expected });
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

  it('keeps the symbols of formats as text, and sends them as they are', () => {
    const read = (body: Block[]) => docFromTree(body, (id) => id).firstChild!.textContent;
    const line = (...inlines: Inline[]): Block[] => [{ type: 'paragraph', lines: [inlines] }];
    const t = (text: string): Inline => ({ type: 'text', text });
    expect(read(line(t('a '), { type: 'bold', children: [t('b')] }, t(' c')))).toBe('a **b** c');
    expect(read(line({ type: 'italic', children: [t('x')] }))).toBe('_x_');
    expect(read(line(t('ab'), { type: 'italic', children: [t('c')] }))).toBe('ab<i>c</i>');
    expect(read(line({ type: 'code', text: 'n' }))).toBe('`n`');
    expect(read(line({ type: 'code', text: 'a`b' }))).toBe('<code>a`b</code>');
    expect(read(line({ type: 'bold', children: [t(' x ')] }))).toBe('<b> x </b>');
    expect(read(line(t('a*b')))).toBe('a\\*b');
    // What is typed goes out as it is
    expect(bodyFromDoc(docFromText('a **b** `c` *d*'))).toBe('a **b** `c` *d*');
  });

  it('keeps links and sub as marks', () => {
    const doc = docFromTree([{ type: 'paragraph', lines: [[{ type: 'link', href: 'https://a.b/', text: 'x' }, { type: 'sub', children: [{ type: 'text', text: 'y' }] }]] }], (id) => id);
    expect(doc.firstChild!.child(0).marks.map((m) => m.type.name)).toEqual(['link']);
    expect(doc.firstChild!.child(1).marks.map((m) => m.type.name)).toEqual(['sub']);
    expect(bodyFromDoc(doc)).toBe('[x](https://a.b/)<sub>y</sub>');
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
