// The rich composer's document: the same kinds of blocks and inlines as the message tree (lib/markdown.ts).
// Each top-level paragraph is one line of the body, so Enter makes a new line as in the plain input.
import { Schema, type MarkSpec, type NodeSpec } from 'prosemirror-model';

const nodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },
  paragraph: {
    content: 'inline*',
    group: 'block',
    parseDOM: [{ tag: 'p' }, { tag: 'div' }],
    toDOM: () => ['p', 0],
  },
  code_block: {
    content: 'text*',
    group: 'block',
    marks: '',
    code: true,
    defining: true,
    attrs: { lang: { default: '' } },
    parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
    toDOM: () => ['pre', ['code', 0]],
  },
  blockquote: {
    content: 'block+',
    group: 'block',
    defining: true,
    parseDOM: [{ tag: 'blockquote' }],
    toDOM: () => ['blockquote', 0],
  },
  bullet_list: {
    content: 'list_item+',
    group: 'block',
    parseDOM: [{ tag: 'ul' }],
    toDOM: () => ['ul', 0],
  },
  ordered_list: {
    content: 'list_item+',
    group: 'block',
    attrs: { order: { default: 1 } },
    parseDOM: [{ tag: 'ol', getAttrs: (dom) => ({ order: Number((dom as HTMLElement).getAttribute('start') ?? 1) || 1 }) }],
    toDOM: (node) => ['ol', node.attrs.order === 1 ? {} : { start: node.attrs.order }, 0],
  },
  list_item: {
    content: 'paragraph block*',
    defining: true,
    parseDOM: [{ tag: 'li' }],
    toDOM: () => ['li', 0],
  },
  text: { group: 'inline' },
  /** A member: shown as @name, sent as <@id> */
  mention: {
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    attrs: { id: {}, label: {} },
    leafText: (node) => `@${node.attrs.label as string}`,
    toDOM: (node) => ['span', { class: 'composer-mention', 'data-user': node.attrs.id }, `@${node.attrs.label as string}`],
  },
  /** A file of the shared folder: shown as its name, sent as [[path|alias]] (with ! when embedded) */
  file_link: {
    group: 'inline',
    inline: true,
    atom: true,
    attrs: { path: {}, alias: { default: null }, embed: { default: false } },
    leafText: (node) => fileLabel(node.attrs.path as string, node.attrs.alias as string | null),
    toDOM: (node) => [
      'span',
      { class: node.attrs.embed ? 'composer-file composer-file-embed' : 'composer-file', title: node.attrs.path },
      fileLabel(node.attrs.path as string, node.attrs.alias as string | null),
    ],
  },
};

const marks: Record<string, MarkSpec> = {
  link: {
    attrs: { href: {} },
    inclusive: false,
    // Only web links come in from a paste (a message's link is http or https)
    parseDOM: [
      {
        tag: 'a[href]',
        getAttrs: (dom) => {
          const href = (dom as HTMLElement).getAttribute('href') ?? '';
          return /^https?:\/\/\S+$/i.test(href) ? { href } : false;
        },
      },
    ],
    toDOM: (mark) => ['a', { href: mark.attrs.href, class: 'composer-link', rel: 'noopener noreferrer' }, 0],
  },
  bold: { parseDOM: [{ tag: 'b' }, { tag: 'strong' }], toDOM: () => ['strong', 0] },
  italic: { parseDOM: [{ tag: 'i' }, { tag: 'em' }], toDOM: () => ['em', 0] },
  underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
  strike: { parseDOM: [{ tag: 's' }, { tag: 'del' }, { tag: 'strike' }], toDOM: () => ['s', 0] },
  highlight: { parseDOM: [{ tag: 'mark' }], toDOM: () => ['mark', 0] },
  sub: { excludes: 'sup', parseDOM: [{ tag: 'sub' }], toDOM: () => ['sub', 0] },
  sup: { excludes: 'sub', parseDOM: [{ tag: 'sup' }], toDOM: () => ['sup', 0] },
  // Inline code can sit inside bold and the like (`**a `b` c**`), but not inside a link
  code: { excludes: 'code link', parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
};

/** The name a file link shows: its alias, or the last part of its path */
export function fileLabel(path: string, alias: string | null): string {
  if (alias) return alias;
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

export const schema = new Schema({ nodes, marks });
