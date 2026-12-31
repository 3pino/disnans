<script lang="ts">
  // The message input that shows formats as they will look (bold, lists, quotes, code, mentions, files).
  // What it sends is the same Markdown body as the plain input (lib/composer/markdown.ts writes it).
  // The outside (Composer, the message editor) uses it through MessageInput, with the same functions as the plain input.
  import { onDestroy, onMount } from 'svelte';
  import { Decoration, DecorationSet, EditorView } from 'prosemirror-view';
  import { Selection } from 'prosemirror-state';
  import { Fragment, Slice, type Node as PMNode } from 'prosemirror-model';
  import Avatar from './Avatar.svelte';
  import SuggestList from '@3pino/ui-kit-web/SuggestList.svelte';
  import Icon from '@3pino/ui-kit-web/Icon.svelte';
  import { client } from '../lib/stores/client.svelte';
  import { findSuggestion, type SuggestItem, type SuggestProvider, type Suggestion } from '../lib/suggest';
  import { mentionProvider } from '../lib/suggest/mention';
  import { emojiProvider } from '../lib/suggest/emoji';
  import { commandHint, slashProvider } from '../lib/suggest/slash';
  import { slashCommands } from '../lib/slashCommands.svelte';
  import { pasteSource } from '@3pino/app-kit-web/core/pasteSource';
  import { readNativeClipboardImage } from '../lib/clipboardImage';
  import { ui } from '../lib/stores/ui.svelte';
  import { prefs } from '../lib/stores/prefs.svelte';
  import { enterComboOf } from '../lib/enterKeys';
  import type { Block } from '../lib/markdown';
  import { schema } from '../lib/composer/schema';
  import { bodyFromDoc, commandText, docFromText, docFromTree } from '../lib/composer/markdown';
  import { caretAt, editorState, isEmptyDoc, lineAtCursor, newline } from '../lib/composer/editor';
  import { applyFormat, scriptAt, type ComposerFormat, type ScriptFormat } from '../lib/composer/format';
  import { closeHistory } from 'prosemirror-history';

  let {
    tree = [],
    placeholder = '',
    maxHeight = 240,
    onsubmit,
    oncancel,
    onfiles,
    onarrowupempty,
    oninput,
    commands = false,
  }: {
    /** The body to start from, as Rust's parser read it */
    tree?: Block[];
    placeholder?: string;
    maxHeight?: number;
    onsubmit?: () => void;
    oncancel?: () => void;
    onfiles?: (files: File[]) => void;
    onarrowupempty?: () => void;
    oninput?: (text: string) => void;
    /** 先頭の `/` でコマンドを補完する（送る側の入力欄だけ。編集では出さない） */
    commands?: boolean;
  } = $props();

  let host: HTMLDivElement | undefined = $state();
  let view: EditorView | undefined;
  /** The document as last seen (for the hint and the empty check) */
  let doc = $state.raw<PMNode | null>(null);
  /** Superscript or subscript is on at the cursor or the selection (FormatBar shows it) */
  let script = $state<ScriptFormat | null>(null);
  let suggest = $state<(Suggestion & { index: number; base: number }) | null>(null);
  let suggestList: SuggestList<SuggestItem> | undefined = $state();

  // svelte-ignore state_referenced_locally
  const providers: SuggestProvider[] = [
    ...(commands ? [slashProvider(() => slashCommands.list)] : []),
    mentionProvider(
      () => client.userList,
      () => {},
    ),
    emojiProvider(),
  ];
  const firstLine = $derived(doc && doc.firstChild?.isTextblock ? doc.firstChild.textContent : '');
  const hint = $derived(commands && !suggest ? commandHint(firstLine, slashCommands.list) : null);

  const nameOf = (id: string) => client.users[id]?.display_name ?? id;

  function body(): string {
    if (!view) return '';
    return commandText(view.state.doc) ?? bodyFromDoc(view.state.doc);
  }

  export function getBody(): string {
    return body().trim();
  }
  /** 下書き用。送る形（メンションは <@id>）で、前後の空白も残す */
  export function getRawBody(): string {
    return body();
  }
  export function getText(): string {
    return view ? view.state.doc.textBetween(0, view.state.doc.content.size, '\n', '') : '';
  }
  export function clear(): void {
    if (!view) return;
    const fresh = editorState(schema.node('doc', null, [schema.node('paragraph')]));
    view.updateState(fresh);
    doc = fresh.doc;
    script = null;
    suggest = null;
  }
  /** 本文の末尾に文章を足す（共有で受け取った本文など） */
  export function appendText(add: string): void {
    if (!add || !view) return;
    const added = docFromText(add).content;
    const tr = view.state.tr;
    if (isEmptyDoc(view.state.doc)) tr.replaceWith(0, tr.doc.content.size, added);
    else tr.insert(tr.doc.content.size, added);
    view.dispatch(tr);
  }
  /** キャレットの位置（なければ末尾）に入れる。`![[名前]]` はファイルとして入れる。入れたあとのキャレットは直後 */
  export function insertAtCaret(add: string): void {
    if (!view) return;
    const state = view.state;
    const { from, to } = state.selection;
    const before = state.doc.textBetween(Math.max(0, from - 1), from, '\n', '￼');
    const sep = from > 1 && before !== '' && !/\s/.test(before) ? ' ' : '';
    const nodes = [...(sep ? [schema.text(sep)] : []), ...inlineFor(add)];
    const tr = state.tr.replaceWith(from, to, nodes);
    tr.setSelection(caretAt(tr.doc, tr.mapping.map(to)));
    view.dispatch(tr);
  }
  /** 本文の中の最初の一致（ファイルの埋め込み、または文字列）を置き換える。見つからなければ false */
  export function replaceText(from: string, to: string): boolean {
    if (!view) return false;
    const found = findInDoc(view.state.doc, from);
    if (!found) return false;
    const tr = view.state.tr;
    if (to === '') tr.delete(found.from, found.to);
    else tr.replaceWith(found.from, found.to, inlineFor(to));
    view.dispatch(tr);
    return true;
  }
  /** A press of a format button (FormatBar). One undo takes it back, and the focus stays */
  export function format(kind: ComposerFormat): void {
    if (!view) return;
    letGoOfIme();
    // apart in the history from what was typed right before and after
    applyFormat(kind)(view.state, (tr) => view!.dispatch(closeHistory(tr)));
    view.dispatch(closeHistory(view.state.tr));
    view.focus();
    picking = false;
    updateSuggest();
  }
  /** The format on at the cursor that the text does not show by itself (reactive) */
  export function activeFormat(): ComposerFormat | null {
    return script;
  }
  /** 本文（送る形）の中に、その文字があるか */
  export function includesText(part: string): boolean {
    return body().includes(part);
  }
  export function focus(): void {
    view?.focus();
  }
  /** An editor that was never focused has its caret at the start */
  export function caretToEnd(): void {
    view?.dispatch(view.state.tr.setSelection(Selection.atEnd(view.state.doc)));
  }
  /** フォーカスを外す（キーボードを閉じる）。本文は消さない */
  export function blur(): void {
    (view?.dom as HTMLElement | undefined)?.blur();
  }

  /** `![[path]]` / `[[path|alias]]` as a file, anything else as text */
  function inlineFor(text: string): PMNode[] {
    const file = /^(!?)\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]$/.exec(text);
    if (file) return [schema.node('file_link', { path: file[2], alias: file[3] ?? null, embed: file[1] === '!' })];
    return text ? [schema.text(text)] : [];
  }

  /** Where a file embed or a text is in the document */
  function findInDoc(d: PMNode, text: string): { from: number; to: number } | null {
    const file = /^(!?)\[\[([^[\]|]+)(?:\|([^[\]]*))?\]\]$/.exec(text);
    let found: { from: number; to: number } | null = null;
    d.descendants((node, pos) => {
      if (found) return false;
      if (file && node.type === schema.nodes.file_link) {
        if (node.attrs.path === file[2] && node.attrs.embed === (file[1] === '!') && (node.attrs.alias ?? null) === (file[3] ?? null))
          found = { from: pos, to: pos + node.nodeSize };
      } else if (!file && node.isText) {
        const i = node.text!.indexOf(text);
        if (i >= 0) found = { from: pos + i, to: pos + i + text.length };
      }
      return !found;
    });
    return found;
  }

  function updateSuggest() {
    if (!view) return;
    const line = lineAtCursor(view.state);
    const s = line && findSuggestion(providers, line.text, line.caret);
    suggest = s && line ? { ...s, index: 0, base: line.base } : null;
  }

  /** IME で変換中か */
  let composing = false;
  /** 候補の選択か書式ボタンのために、こちらからフォーカスを外している間 */
  let picking = false;

  /**
   * 変換中の文字を確定させてから、本文を書き換える（PlainInput の textarea と同じ理由。Android は compositionstart が来ないことがある）。
   * 同じ処理の中でフォーカスを戻すので、キーボードは閉じない
   */
  function letGoOfIme() {
    if (view && (composing || pasteSource().android)) {
      picking = true;
      (view.dom as HTMLElement).blur();
      composing = false;
    }
  }

  function pick(it: SuggestItem) {
    if (!suggest || !view) return;
    letGoOfIme();
    const from = suggest.base + suggest.start;
    const to = Math.max(from, view.state.selection.from);
    const tr = view.state.tr;
    if (it.user) {
      tr.replaceWith(from, to, [schema.node('mention', { id: it.user.id, label: it.user.display_name }), schema.text(' ')]);
    } else {
      tr.insertText(it.insert, from, to);
    }
    tr.setSelection(caretAt(tr.doc, tr.mapping.map(to)));
    suggest = null;
    view.dispatch(tr);
    it.picked?.();
    view.focus();
    picking = false;
    // コマンド名のあとの引数の候補など、続けて出せるものがあれば出す
    updateSuggest();
  }

  function onkeydown(v: EditorView, e: KeyboardEvent): boolean {
    if (e.isComposing || e.keyCode === 229) return false;
    if (suggest && suggestList?.keydown(e)) return true;
    const combo = enterComboOf(e);
    if (combo) {
      const action = prefs.enterKeys[combo];
      if (action === 'send') onsubmit?.();
      else if (action === 'newline') newline(v.state, v.dispatch, v);
      return true;
    }
    if (e.key === 'Escape' && oncancel) {
      oncancel();
      return true;
    }
    if (e.key === 'ArrowUp' && onarrowupempty && isEmptyDoc(v.state.doc)) {
      onarrowupempty();
      return true;
    }
    return false;
  }

  function onpaste(e: ClipboardEvent): boolean {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length && onfiles) {
      onfiles(files);
      return true;
    }
    // Linux の WebKitGTK は、画像のペーストで clipboardData.files が空になることがある
    if (onfiles && pasteSource().linuxDesktop && (e.clipboardData?.getData('text/plain') ?? '') === '' && (e.clipboardData?.getData('text/html') ?? '') === '') {
      void pasteNativeImage();
      return true;
    }
    return false;
  }

  async function pasteNativeImage() {
    try {
      const file = await readNativeClipboardImage();
      if (file && onfiles) onfiles([file]);
    } catch (e) {
      ui.toast(`画像を貼り付けられませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }

  onMount(() => {
    // svelte-ignore state_referenced_locally
    const state = editorState(tree.length ? docFromTree(tree, nameOf) : schema.node('doc', null, [schema.node('paragraph')]));
    doc = state.doc;
    view = new EditorView(host!, {
      state,
      attributes: (s) => ({
        class: 'message-input-rich scroll',
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-placeholder': placeholder,
        enterkeyhint: prefs.enterKeys.enter === 'send' ? 'send' : 'enter',
        style: `max-height: min(${maxHeight}px, 40vh)`,
      }),
      handleKeyDown: onkeydown,
      handlePaste: (_v, e) => onpaste(e),
      // A pasted text keeps its lines (and its empty lines) as lines; it is not read as Markdown
      clipboardTextParser: (text, $context) => {
        const plain = text.replace(/\r\n?/g, '\n');
        if ($context.parent.type.spec.code) return plain ? new Slice(Fragment.from(schema.text(plain)), 0, 0) : Slice.empty;
        const d = docFromText(plain);
        // Open at both ends, so the first and the last line join the lines around the cursor
        return d.slice(1, d.content.size - 1);
      },
      decorations: (s) =>
        placeholder && isEmptyDoc(s.doc)
          ? DecorationSet.create(s.doc, [Decoration.node(0, s.doc.firstChild!.nodeSize, { class: 'message-input-rich-placeholder', 'data-placeholder': placeholder })])
          : null,
      handleDOMEvents: {
        compositionstart: () => {
          composing = true;
          return false;
        },
        compositionend: () => {
          composing = false;
          return false;
        },
        blur: () => {
          // 候補を選ぶために外したときは、続けて出す候補を消さない
          if (!picking) setTimeout(() => (suggest = null), 150);
          return false;
        },
        click: () => {
          updateSuggest();
          return false;
        },
      },
      dispatchTransaction(tr) {
        if (!view) return;
        const next = view.state.apply(tr);
        view.updateState(next);
        doc = next.doc;
        script = scriptAt(next);
        if (tr.docChanged) {
          oninput?.(body());
          updateSuggest();
        } else if (tr.selectionSet) {
          updateSuggest();
        }
      },
    });
  });

  onDestroy(() => {
    view?.destroy();
    view = undefined;
  });
</script>

<div class="message-input">
  {#if suggest}
    <SuggestList
      bind:this={suggestList}
      bind:index={suggest.index}
      class="message-input-suggestions"
      label={suggest.label}
      items={suggest.items}
      key={(it) => it.key}
      onpick={pick}
      onclose={() => (suggest = null)}
    >
      {#snippet item(it)}
        {#if it.user}
          <Avatar user={it.user} id={it.user.id} size={22} />
        {:else if it.emoji}
          <span class="message-input-suggest-emoji">{it.emoji}</span>
        {:else if it.icon}
          <span class="message-input-suggest-icon"><Icon icon={it.icon} size={18} /></span>
        {/if}
        <span class="suggest-list-item-title">{it.title}</span>
        {#if it.detail}
          <span class="suggest-list-item-detail">{it.detail}</span>
        {/if}
      {/snippet}
    </SuggestList>
  {:else if hint}
    <div class="message-input-hint" role="status">
      <span class="message-input-hint-name">/{hint.name}</span>
      {#if hint.args}<span class="message-input-hint-args">{hint.args}</span>{/if}
      <span class="message-input-hint-description">{hint.description}</span>
    </div>
  {/if}
  <div class="message-input-rich-host" bind:this={host}></div>
</div>

<style>
  .message-input {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
  }
  .message-input-rich-host {
    flex: 1;
    min-width: 0;
    display: flex;
  }
  .message-input-rich-host :global(.message-input-rich) {
    flex: 1;
    min-width: 0;
    outline: none;
    padding: var(--space-4) var(--space-2);
    line-height: var(--lh-body);
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .message-input-rich-host :global(.message-input-rich p) {
    margin: 0;
    min-height: 1lh;
  }
  /* 空のときだけ、1 行目にプレースホルダーを出す */
  .message-input-rich-host :global(.message-input-rich-placeholder::before) {
    content: attr(data-placeholder);
    color: var(--text-muted);
    opacity: 0.8;
    pointer-events: none;
    float: left;
    height: 0;
  }
  .message-input-rich-host :global(.message-input-rich ul),
  .message-input-rich-host :global(.message-input-rich ol) {
    margin: 0;
    padding-left: 1.5em;
  }
  .message-input-rich-host :global(.message-input-rich blockquote) {
    margin: 0;
    padding-left: var(--space-4);
    border-left: 3px solid var(--border);
    color: var(--text-muted);
  }
  .message-input-rich-host :global(.message-input-rich pre) {
    margin: 0;
    padding: var(--space-2) var(--space-4);
    background: var(--surface-2, var(--surface));
    border-radius: var(--radius-sm, 4px);
    font-family: var(--mono);
    font-size: 0.92em;
    white-space: pre-wrap;
  }
  .message-input-rich-host :global(.message-input-rich code) {
    font-family: var(--mono);
    font-size: 0.92em;
    padding: 0 0.2em;
    background: var(--surface-2, var(--surface));
    border-radius: 3px;
  }
  .message-input-rich-host :global(.message-input-rich pre code) {
    padding: 0;
    background: none;
  }
  /* 書式（lib/composer/live.ts）。記号は文字として残っていて、カーソルのある行だけ見せる */
  .message-input-rich-host :global(.md-bold) {
    font-weight: var(--fw-bold, 700);
  }
  .message-input-rich-host :global(.md-italic) {
    font-style: italic;
  }
  .message-input-rich-host :global(.md-underline) {
    text-decoration: underline;
  }
  .message-input-rich-host :global(.md-strike) {
    text-decoration: line-through;
  }
  .message-input-rich-host :global(.md-highlight) {
    background: var(--highlight, color-mix(in srgb, var(--accent) 25%, transparent));
    color: inherit;
  }
  .message-input-rich-host :global(.md-code) {
    font-family: var(--mono);
    font-size: 0.92em;
    background: var(--surface-2, var(--surface));
    border-radius: 3px;
  }
  .message-input-rich-host :global(.md-mark) {
    display: none;
  }
  .message-input-rich-host :global(.message-input-rich.ProseMirror-focused .md-active .md-mark) {
    display: inline;
    color: var(--text-muted);
    font-weight: normal;
    font-style: normal;
    text-decoration: none;
  }
  .message-input-rich-host :global(.composer-mention),
  .message-input-rich-host :global(.composer-file) {
    color: var(--accent);
    background: color-mix(in srgb, var(--accent) 12%, transparent);
    border-radius: 3px;
    padding: 0 0.15em;
  }
  /* 埋め込みの印（Lucide の paperclip）。疑似要素なので、本文のコピー・選択・カーソルには入らない。
     箱は絵と同じ大きさにする（WebKitGTK は、mask より大きいインラインの箱の残りを塗りつぶす） */
  .message-input-rich-host :global(.composer-file-embed)::before {
    content: '';
    display: inline-block;
    width: 1em;
    height: 1em;
    margin-right: var(--space-2);
    vertical-align: -0.125em;
    background: currentColor;
    mask: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m16 6-8.414 8.586a2 2 0 0 0 2.829 2.829l8.414-8.586a4 4 0 1 0-5.657-5.657l-8.379 8.551a6 6 0 1 0 8.485 8.485l8.379-8.551'/%3E%3C/svg%3E")
      center / contain no-repeat;
  }
  .message-input-rich-host :global(.composer-link) {
    color: var(--accent);
  }
  .message-input > :global(.message-input-suggestions),
  .message-input-hint {
    position: absolute;
    left: var(--message-input-suggest-inset, -8px);
    right: var(--message-input-suggest-inset, -8px);
    bottom: calc(100% + 10px);
  }
  .message-input-suggest-icon {
    display: grid;
    place-items: center;
    width: 22px;
    flex: none;
    color: var(--text-muted);
  }
  .message-input-suggest-emoji {
    width: 22px;
    font-size: var(--fs-lg);
    line-height: 1;
    text-align: center;
  }
  .message-input-hint {
    display: flex;
    align-items: baseline;
    gap: var(--space-4);
    padding: var(--space-3) var(--space-6);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    box-shadow: var(--shadow);
    font-size: var(--fs-sm);
    pointer-events: none;
    z-index: 20;
  }
  .message-input-hint-name {
    font-weight: var(--fw-semibold);
  }
  .message-input-hint-args {
    color: var(--accent);
  }
  .message-input-hint-description {
    min-width: 0;
    color: var(--text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
