<script lang="ts">
  // メッセージの入力欄。設定（prefs.richComposer）で、書式をそのまま表示する入力欄（RichInput）か、
  // 記号のまま書く入力欄（PlainInput）を出す。どちらも送る本文は同じ Markdown で、外から使う関数も同じ。
  // 書式の入力欄は、始めの本文（下書き・編集する本文）を Rust の解析で読む。読めない（Tauri の外など）ときは記号のまま書く入力欄にする。
  import { onMount, untrack } from 'svelte';
  import PlainInput from './PlainInput.svelte';
  import RichInput from './RichInput.svelte';
  import { prefs } from '../lib/stores/prefs.svelte';
  import { markdownTreeOf } from '../lib/transport/markdownTree';
  import type { Block } from '../lib/markdown';
  import type { ComposerFormat } from '../lib/composer/format';

  let props: {
    initial?: string;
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

  const initial = untrack(() => props.initial ?? '');
  /** 入力欄の種類は、出したときに決める（途中で設定を変えても、書いている途中の入力欄は変えない） */
  let mode = $state<'loading' | 'rich' | 'plain'>(untrack(() => (!prefs.richComposer ? 'plain' : initial.trim() === '' ? 'rich' : 'loading')));
  let tree = $state.raw<Block[]>([]);
  let inner: PlainInput | RichInput | undefined = $state();

  onMount(() => {
    if (mode !== 'loading') return;
    let alive = true;
    void markdownTreeOf(initial).then((t) => {
      if (!alive) return;
      if (t) tree = t;
      mode = t ? 'rich' : 'plain';
      if (focusWhenReady) void Promise.resolve().then(() => inner?.focus());
    });
    return () => {
      alive = false;
    };
  });

  /** 読み込み中に focus を頼まれたら、出したあとにする */
  let focusWhenReady = false;

  export function getBody(): string {
    return inner ? inner.getBody() : initial.trim();
  }
  /** 下書き用。送る形（メンションは <@id>）で、前後の空白も残す */
  export function getRawBody(): string {
    return inner ? inner.getRawBody() : initial;
  }
  export function getText(): string {
    return inner ? inner.getText() : initial;
  }
  /** Whether the editor is there to take edits (reactive) */
  export function isReady(): boolean {
    return inner !== undefined;
  }
  export function caretToEnd(): void {
    inner?.caretToEnd();
  }
  export function clear(): void {
    inner?.clear();
  }
  /** 本文の末尾に文章を足す（共有で受け取った本文など） */
  export function appendText(add: string): void {
    inner?.appendText(add);
  }
  /** 本文のキャレットの位置（なければ末尾）に文を入れる */
  export function insertAtCaret(add: string): void {
    inner?.insertAtCaret(add);
  }
  /** 本文の中の最初の一致を置き換える。見つからなければ false（本文は変えない） */
  export function replaceText(from: string, to: string): boolean {
    return inner?.replaceText(from, to) ?? false;
  }
  /** 選択した文字かキャレットの位置に、書式を付け外しする */
  export function format(kind: ComposerFormat): void {
    inner?.format(kind);
  }
  /** The format on at the cursor that the text does not show by itself (reactive; the plain input shows its tags) */
  export function activeFormat(): ComposerFormat | null {
    return inner && 'activeFormat' in inner ? inner.activeFormat() : null;
  }
  /** 本文の中に、その文字があるか */
  export function includesText(part: string): boolean {
    return inner ? inner.includesText(part) : initial.includes(part);
  }
  export function focus(): void {
    if (inner) inner.focus();
    else focusWhenReady = true;
  }
  /** フォーカスを外す（キーボードを閉じる）。本文は消さない */
  export function blur(): void {
    focusWhenReady = false;
    inner?.blur();
  }
</script>

{#if mode === 'rich'}
  <RichInput
    bind:this={inner}
    {tree}
    placeholder={props.placeholder}
    maxHeight={props.maxHeight}
    onsubmit={props.onsubmit}
    oncancel={props.oncancel}
    onfiles={props.onfiles}
    onarrowupempty={props.onarrowupempty}
    oninput={props.oninput}
    commands={props.commands}
  />
{:else if mode === 'plain'}
  <PlainInput
    bind:this={inner}
    {initial}
    placeholder={props.placeholder}
    maxHeight={props.maxHeight}
    onsubmit={props.onsubmit}
    oncancel={props.oncancel}
    onfiles={props.onfiles}
    onarrowupempty={props.onarrowupempty}
    oninput={props.oninput}
    commands={props.commands}
  />
{:else}
  <!-- 始めの本文を読んでいる間（すぐ終わる）。高さだけ取っておく -->
  <div class="message-input message-input-loading" aria-busy="true"></div>
{/if}

<style>
  .message-input-loading {
    flex: 1;
    min-width: 0;
    min-height: calc(var(--lh-body) * 1em + var(--space-4) * 2);
  }
</style>
