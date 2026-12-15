// Between the message body (the Markdown that is sent) and the rich composer's document.
// Reading uses the tree that Rust's parser made (lib/markdown.ts types), so the composer and the message
// view read a body the same way. Writing makes a body that Rust's parser reads back to the same tree
// (crates/client-core/tests/fixtures/view/markdown_roundtrip.json checks both sides).
import type { Mark, Node as PMNode } from 'prosemirror-model';
import type { Block, Inline } from '../markdown';
import { schema } from './schema';

// ---- tree → document ----

/** The document for a body's tree. nameOf gives a member's name for a mention */
export function docFromTree(blocks: Block[], nameOf: (id: string) => string): PMNode {
  const content = blocksToNodes(blocks, nameOf);
  return schema.node('doc', null, content.length ? content : [schema.node('paragraph')]);
}

/** The document for plain text: one paragraph per line, nothing read as Markdown */
export function docFromText(text: string): PMNode {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  return schema.node(
    'doc',
    null,
    lines.map((line) => schema.node('paragraph', null, line ? [schema.text(line)] : [])),
  );
}

function blocksToNodes(blocks: Block[], nameOf: (id: string) => string): PMNode[] {
  const out: PMNode[] = [];
  let prev: Block['type'] | null = null;
  for (const block of blocks) {
    // Two paragraphs in a row were apart by an empty line: keep it, or they would join on the way back
    if (block.type === 'paragraph' && prev === 'paragraph') out.push(schema.node('paragraph'));
    out.push(...blockToNodes(block, nameOf));
    prev = block.type;
  }
  return out;
}

function blockToNodes(block: Block, nameOf: (id: string) => string): PMNode[] {
  switch (block.type) {
    case 'paragraph':
      return block.lines.map((line) => schema.node('paragraph', null, inlinesToNodes(line, [], nameOf)));
    case 'code':
      return [schema.node('code_block', { lang: block.lang }, block.text ? [schema.text(block.text)] : [])];
    case 'quote': {
      const inner = blocksToNodes(block.children, nameOf);
      return [schema.node('blockquote', null, inner.length ? inner : [schema.node('paragraph')])];
    }
    case 'list': {
      const items = block.items.map((item) => {
        const lines = item.lines.map((line) => schema.node('paragraph', null, inlinesToNodes(line, [], nameOf)));
        const children = blocksToNodes(item.children, nameOf);
        // A paragraph right under the item's lines was apart by an empty line
        if (item.children[0]?.type === 'paragraph') children.unshift(schema.node('paragraph'));
        return schema.node('list_item', null, [...(lines.length ? lines : [schema.node('paragraph')]), ...children]);
      });
      return [block.ordered ? schema.node('ordered_list', { order: block.start }, items) : schema.node('bullet_list', null, items)];
    }
  }
}

/**
 * The nodes for a line's inlines. Bold, italic and the like come as their symbols (`**x**`, written the way the writer below writes them,
 * so that Rust's parser reads the body back to the same tree) and text keeps its escapes (`\*`): the composer draws them (lib/composer/live.ts).
 * Only links, sub and sup are marks. before and after are the characters just around the inlines
 */
function inlinesToNodes(inlines: Inline[], marks: readonly Mark[], nameOf: (id: string) => string, before?: string, after?: string): PMNode[] {
  const out: PMNode[] = [];
  let prev = before;
  inlines.forEach((it, i) => {
    const next = i + 1 < inlines.length ? firstChar(inlines[i + 1]) : after;
    const start = out.length;
    out.push(...inlineToNodes(it, marks, nameOf, prev, next));
    prev = lastCharOf(out.slice(start)) ?? prev;
  });
  return out;
}

/** The last character as written of nodes (to see what comes before the next inline) */
function lastCharOf(nodes: PMNode[]): string | undefined {
  const last = nodes[nodes.length - 1];
  if (!last) return undefined;
  if (last.isText) return last.marks.some((m) => m.type.name === 'link') ? ')' : last.text![last.text!.length - 1];
  return last.type.name === 'mention' ? '>' : ']';
}

function inlineToNodes(it: Inline, marks: readonly Mark[], nameOf: (id: string) => string, before: string | undefined, after: string | undefined): PMNode[] {
  const text = (s: string, m: readonly Mark[] = marks) => (s ? [schema.text(s, m)] : []);
  switch (it.type) {
    case 'text':
      return text(escapeText(it.text, before, after));
    case 'code':
      return text(it.text.includes('`') ? `<code>${it.text}</code>` : '`' + it.text + '`');
    case 'link':
      return text(it.text, schema.marks.link.create({ href: it.href }).addToSet(marks));
    case 'mention':
      return [schema.node('mention', { id: it.userId, label: nameOf(it.userId) }, undefined, marks)];
    case 'fileLink':
      return [schema.node('file_link', { path: it.path, alias: it.alias, embed: it.embed }, undefined, marks)];
    case 'sub':
    case 'sup':
      return inlinesToNodes(it.children, schema.marks[it.type].create().addToSet(marks), nameOf, before, after);
    default: {
      const delim = delimiterFor(it, before, after);
      if (delim !== null) return [...text(delim), ...inlinesToNodes(it.children, marks, nameOf, delim[delim.length - 1], delim[0]), ...text(delim)];
      const tag = TAGS[it.type];
      return [...text(`<${tag}>`), ...inlinesToNodes(it.children, marks, nameOf, '>', '<'), ...text(`</${tag}>`)];
    }
  }
}

// ---- document → body ----

/** The body to send for the document. Lines keep their spaces (the caller trims when it sends) */
export function bodyFromDoc(doc: PMNode): string {
  return blockLines(doc).join('\n');
}

function blockLines(parent: PMNode): string[] {
  const lines: string[] = [];
  parent.forEach((node) => lines.push(...nodeLines(node)));
  return lines;
}

function nodeLines(node: PMNode): string[] {
  switch (node.type.name) {
    case 'paragraph':
      return [lineStart(inlineMarkdown(inlineTree(node), undefined, undefined, true))];
    case 'code_block': {
      const text = node.textContent;
      return ['```' + (node.attrs.lang as string), ...(text === '' ? [] : text.split('\n')), '```'];
    }
    case 'blockquote':
      return blockLines(node).map((l) => (l === '' ? '>' : `> ${l}`));
    case 'bullet_list':
    case 'ordered_list': {
      const ordered = node.type.name === 'ordered_list';
      const start = ordered ? (node.attrs.order as number) : 1;
      const lines: string[] = [];
      node.forEach((item, _offset, index) => {
        const marker = ordered ? `${start + index}. ` : '- ';
        const pad = ' '.repeat(marker.length);
        blockLines(item).forEach((l, i) => lines.push(i === 0 ? marker + l : l === '' ? '' : pad + l));
      });
      return lines;
    }
    default:
      return [node.textContent];
  }
}

/** A line that would start a list, a quote or a code block, written so that it stays a line of text */
function lineStart(line: string): string {
  const m = /^([ \t]*)(.*)$/s.exec(line);
  if (!m) return line;
  const [, indent, rest] = m;
  if (/^[-+][ \t]/.test(rest)) return `${indent}\\${rest}`;
  if (/^>/.test(rest)) return `${indent}\\${rest}`;
  const ordered = /^(\d{1,9})([.)][ \t].*)$/s.exec(rest);
  if (ordered) return `${indent}${ordered[1]}\\${ordered[2]}`;
  return line;
}

type Leaf = { node: PMNode; marks: readonly Mark[] };

const WRAP_ORDER = ['sub', 'sup'] as const;
type WrapName = (typeof WRAP_ORDER)[number];

/** The paragraph's content as a tree of the same kind the parser makes (marks become nested wraps) */
export function inlineTree(paragraph: PMNode): Inline[] {
  const leaves: Leaf[] = [];
  paragraph.forEach((node) => leaves.push({ node, marks: node.marks }));
  return buildTree(leaves, new Set());
}

function wrapOf(leaf: Leaf, done: Set<string>): WrapName | null {
  for (const name of WRAP_ORDER) if (!done.has(name) && leaf.marks.some((m) => m.type.name === name)) return name;
  return null;
}

function buildTree(leaves: Leaf[], done: Set<string>): Inline[] {
  const out: Inline[] = [];
  let i = 0;
  while (i < leaves.length) {
    const wrap = wrapOf(leaves[i], done);
    if (wrap === null) {
      // Leaves with no wrap left: text, code, links (one link per run of the same href), mentions, files
      const leaf = leaves[i];
      const href = linkOf(leaf);
      if (href !== null) {
        let text = leaf.node.text ?? '';
        let j = i + 1;
        while (j < leaves.length && wrapOf(leaves[j], done) === null && linkOf(leaves[j]) === href) text += leaves[j++].node.text ?? '';
        pushInline(out, { type: 'link', href, text });
        i = j;
        continue;
      }
      pushInline(out, leafInline(leaf));
      i++;
      continue;
    }
    let j = i + 1;
    while (j < leaves.length && leaves[j].marks.some((m) => m.type.name === wrap) && !done.has(wrap)) j++;
    const inner = new Set(done).add(wrap);
    out.push({ type: wrap, children: buildTree(leaves.slice(i, j), inner) } as Inline);
    i = j;
  }
  return out;
}

function linkOf(leaf: Leaf): string | null {
  const link = leaf.marks.find((m) => m.type.name === 'link');
  return link && leaf.node.isText ? (link.attrs.href as string) : null;
}

function leafInline(leaf: Leaf): Inline {
  const node = leaf.node;
  if (node.type.name === 'mention') return { type: 'mention', userId: node.attrs.id as string };
  if (node.type.name === 'file_link')
    return { type: 'fileLink', path: node.attrs.path as string, alias: node.attrs.alias as string | null, embed: node.attrs.embed as boolean };
  return { type: 'text', text: node.text ?? '' };
}

/** Adds an inline, joining text to the text before it */
function pushInline(out: Inline[], it: Inline): void {
  const last = out[out.length - 1];
  if (it.type === 'text' && last?.type === 'text') last.text += it.text;
  else out.push(it);
}

const isSpace = (c: string | undefined) => c !== undefined && /\s/u.test(c);
const isWord = (c: string | undefined) => c !== undefined && (c === '_' || /[\p{L}\p{N}]/u.test(c));

/** The first character of an inline as written (to see what follows a closing mark) */
function firstChar(it: Inline | undefined): string | undefined {
  if (!it) return undefined;
  switch (it.type) {
    case 'text':
      return it.text[0];
    case 'code':
      return '`';
    case 'link':
      return it.href === it.text ? 'h' : '[';
    case 'mention':
      return '<';
    case 'fileLink':
      return it.embed ? '!' : '[';
    default:
      return '<';
  }
}

/** The plain text of inlines (to see where a wrap starts and ends) */
function plain(inlines: Inline[]): string {
  return inlines
    .map((it) => {
      switch (it.type) {
        case 'text':
        case 'code':
        case 'link':
          return it.text;
        case 'mention':
          return '@';
        case 'fileLink':
          return 'f';
        default:
          return plain(it.children);
      }
    })
    .join('');
}

type WrapType = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'sub' | 'sup';
const TAGS: Record<WrapType, string> = { bold: 'b', italic: 'i', underline: 'u', strike: 's', highlight: 'mark', sub: 'sub', sup: 'sup' };
const DELIMS: Partial<Record<WrapType, string>> = { bold: '**', italic: '_', underline: '__', strike: '~~', highlight: '==' };

/** The symbol that writes a wrap (`**` for bold), or null when it has to be a tag (`<b> x </b>`: edges with spaces, or a symbol that would read wrongly next to its neighbours) */
function delimiterFor(it: Extract<Inline, { children: Inline[] }>, before: string | undefined, after: string | undefined): string | null {
  const text = plain(it.children);
  const delim = DELIMS[it.type];
  if (delim === undefined) return null;
  const edgesOk = text !== '' && !isSpace(text[0]) && !isSpace(text[text.length - 1]);
  const underscore = delim.startsWith('_');
  const ok =
    edgesOk &&
    // `_` and `__` open and close only away from words (snake_case stays text)
    (!underscore || (!isWord(before) && !isWord(after))) &&
    // The same character on both sides would read as a longer delimiter
    before !== delim[0] &&
    after !== delim[0];
  return ok ? delim : null;
}

/**
 * Writes inlines as the body's Markdown. before is the character written just before them.
 * raw: the text is written as it is (the composer keeps the symbols it needs in its text, so it escapes nothing)
 */
export function inlineMarkdown(inlines: Inline[], before?: string, after?: string, raw = false): string {
  let out = '';
  inlines.forEach((it, i) => {
    const prev = out === '' ? before : out[out.length - 1];
    const next = i + 1 < inlines.length ? firstChar(inlines[i + 1]) : after;
    out += inlineOne(it, prev, next, raw);
  });
  return out;
}

function inlineOne(it: Inline, before: string | undefined, after: string | undefined, raw: boolean): string {
  switch (it.type) {
    case 'text':
      return raw ? it.text : escapeText(it.text, before, after);
    case 'code':
      return it.text.includes('`') ? `<code>${it.text}</code>` : '`' + it.text + '`';
    case 'link':
      if (it.text === it.href && /^https?:\/\/\S+$/i.test(it.href) && !isWord(before)) return it.href;
      return `[${it.text.replace(/[[\]\\]/g, (c) => '\\' + c)}](${it.href})`;
    case 'mention':
      return `<@${it.userId}>`;
    case 'fileLink':
      return `${it.embed ? '!' : ''}[[${it.path}${it.alias ? `|${it.alias}` : ''}]]`;
    default: {
      const delim = delimiterFor(it, before, after);
      if (delim !== null) return delim + inlineMarkdown(it.children, delim[delim.length - 1], delim[0], raw) + delim;
      const tag = TAGS[it.type];
      return `<${tag}>${inlineMarkdown(it.children, '>', '<', raw)}</${tag}>`;
    }
  }
}

/** Text written so that it stays text (no Markdown, tags or mentions start in it) */
function escapeText(text: string, before: string | undefined, after: string | undefined): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const prev = i === 0 ? before : text[i - 1];
    const next = i + 1 < text.length ? text[i + 1] : after;
    switch (c) {
      case '\\':
      case '*':
      case '`':
      case '[':
        out += '\\' + c;
        break;
      case '_':
        out += isWord(prev) && isWord(next) ? c : '\\' + c;
        break;
      case '~':
      case '=':
        out += prev === c || next === c || prev === undefined || next === undefined ? '\\' + c : c;
        break;
      case '<':
        out += next !== undefined && /[@/A-Za-z]/.test(next) ? '\\' + c : c;
        break;
      default:
        out += c;
    }
  }
  return out;
}

/**
 * A slash command (`/remind 1h ...`) is not a message: its arguments go to the command as typed, without Markdown escapes.
 * The plain text of the document when it is one unformatted line that starts with `/`, otherwise null
 */
export function commandText(doc: PMNode): string | null {
  if (doc.childCount !== 1 || doc.firstChild!.type !== schema.nodes.paragraph) return null;
  let out = '';
  let plain = true;
  doc.firstChild!.forEach((node) => {
    if (node.marks.length) plain = false;
    if (node.isText) out += node.text;
    else if (node.type.name === 'mention') out += `<@${node.attrs.id as string}>`;
    else out += inlineMarkdown([leafInline({ node, marks: [] })]);
  });
  return plain && out.startsWith('/') ? out : null;
}
