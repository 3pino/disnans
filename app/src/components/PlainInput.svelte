<script lang="ts">
  import { tick } from 'svelte';
  import Avatar from './Avatar.svelte';
  import SuggestList from '@3pino/ui-kit-web/SuggestList.svelte';
  import Icon from '@3pino/ui-kit-web/Icon.svelte';
  import { client } from '../lib/stores/client.svelte';
  import { bodyToDraft, draftToBody } from '../lib/mentions';
  import { applySuggestion, findSuggestion, type SuggestItem, type SuggestProvider, type Suggestion } from '../lib/suggest';
  import { mentionProvider } from '../lib/suggest/mention';
  import { emojiProvider } from '../lib/suggest/emoji';
  import { commandHint, slashProvider } from '../lib/suggest/slash';
  import { slashCommands } from '../lib/slashCommands.svelte';
  import { pasteSource } from '@3pino/app-kit-web/core/pasteSource';
  import { readNativeClipboardImage } from '../lib/clipboardImage';
  import { ui } from '../lib/stores/ui.svelte';
  import { prefs } from '../lib/stores/prefs.svelte';
  import { enterComboOf, insertNewline, insertsNewlineByDefault } from '../lib/enterKeys';
  import { insertAt, replaceFirst } from '../lib/composerAttach';
  import { formatText, type ComposerFormat, type TextEdit } from '../lib/composer/format';

  let {
    initial = '',
    placeholder = '',
    maxHeight = 240,
    onsubmit,
    oncancel,
    onfiles,
    onarrowupempty,
    oninput,
    commands = false,
  }: {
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

  const mentionMap = new Map<string, string>();
  // svelte-ignore state_referenced_locally
  let text = $state(bodyToDraft(initial, client.users, mentionMap));
  let ta: HTMLTextAreaElement | undefined = $state();
  /** 高さを測るための、画面に出さない複製（resize で使う） */
  let mirror: HTMLDivElement | undefined;
  let suggest = $state<(Suggestion & { index: number }) | null>(null);
  let suggestList: SuggestList<SuggestItem> | undefined = $state();

  // 補完の出どころ。先に合ったものを出す
  // svelte-ignore state_referenced_locally
  const providers: SuggestProvider[] = [
    ...(commands ? [slashProvider(() => slashCommands.list)] : []),
    mentionProvider(
      () => client.userList,
      (u) => mentionMap.set(u.display_name, u.id),
    ),
    emojiProvider(),
  ];
  /** `/コマンド ` まで打ったときに出す、引数の書き方 */
  const hint = $derived(commands && !suggest ? commandHint(text, slashCommands.list) : null);

  export function getBody(): string {
    return draftToBody(text, mentionMap).trim();
  }
  /** 下書き用。送る形（メンションは <@id>）で、前後の空白も残す */
  export function getRawBody(): string {
    return draftToBody(text, mentionMap);
  }
  export function getText(): string {
    return text;
  }
  export function clear(): void {
    text = '';
    mentionMap.clear();
    suggest = null;
    void tick().then(resize);
  }
  /** 本文の末尾に文章を足す（共有で受け取った本文など） */
  export function appendText(add: string): void {
    if (!add) return;
    text = text === '' ? add : `${text.replace(/\s+$/, '')}\n${add}`;
    oninput?.(text);
  }
  /** 本文のキャレットの位置（なければ末尾）に文を入れる。入れたあとのキャレットは文の直後 */
  export function insertAtCaret(add: string): void {
    applyEdit(insertAt(text, ta?.selectionStart ?? text.length, add));
  }
  /** 本文の中の最初の一致を置き換える。見つからなければ false（本文は変えない） */
  export function replaceText(from: string, to: string): boolean {
    const next = replaceFirst(text, from, to);
    if (next) applyEdit(next);
    return next !== null;
  }
  /** A press of a format button (FormatBar). One undo takes it back, and the focus stays */
  export function format(kind: ComposerFormat): void {
    if (!ta) return;
    letGoOfIme();
    const edit = formatText(ta.value, ta.selectionStart, ta.selectionEnd, kind);
    ta.focus();
    if (edit) {
      if (edit.from !== edit.to || edit.insert) rewrite(edit);
      ta.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    }
    picking = false;
    updateSuggest();
  }
  /** Replaces a range as typing does, so that the textarea's own undo takes it back */
  function rewrite({ from, to, insert }: TextEdit): void {
    if (!ta) return;
    const next = ta.value.slice(0, from) + insert + ta.value.slice(to);
    // moving the caret away first keeps the edit out of the undo step of the typing before it
    ta.setSelectionRange(0, 0);
    ta.setSelectionRange(from, to);
    // jsdom has no execCommand
    document.execCommand?.(insert ? 'insertText' : 'delete', false, insert);
    if (ta.value !== next) ta.value = next;
    if (text !== ta.value) {
      text = ta.value;
      oninput?.(text);
    }
  }
  /** 本文の中に、その文字があるか */
  export function includesText(part: string): boolean {
    return text.includes(part);
  }
  export function focus(): void {
    ta?.focus();
  }
  export function caretToEnd(): void {
    ta?.setSelectionRange(text.length, text.length);
  }
  /** フォーカスを外す（キーボードを閉じる）。本文は消さない */
  export function blur(): void {
    ta?.blur();
  }

  /** 本文を書き換える（キャレットは指定の位置へ。フォーカスは動かさない） */
  function applyEdit(next: { text: string; caret: number }): void {
    text = next.text;
    oninput?.(text);
    void tick().then(() => {
      ta?.setSelectionRange(next.caret, next.caret);
      resize();
    });
  }

  /** 複製にも適用する、入力欄の字体と余白のスタイル（折り返しを入力欄と同じに数えるため） */
  const MIRROR_PROPS = [
    'font-family',
    'font-size',
    'font-weight',
    'font-style',
    'font-variant',
    'letter-spacing',
    'word-spacing',
    'line-height',
    'tab-size',
    'padding-top',
    'padding-right',
    'padding-bottom',
    'padding-left',
    'box-sizing',
  ];

  /**
   * 入力欄の高さを、中身に合わせる（上限は maxHeight と CSS の max-height のうち小さいほう）。
   * 高さを測るのに入力欄を `height: auto` に縮めると、入力欄と一覧の高さが一瞬変わり、
   * 一覧の位置や入力欄の内側のスクロールが飛んでしまうので、測るのは隠れた複製（mirror）でする。
   * 上限を超えたときは、キャレットの行が入力欄の中で見えるように内側のスクロールを合わせる
   */
  function resize() {
    if (!ta || !mirror) return;
    // 画面に出ていない（親が display: none など）ときは測れない（幅も高さも 0 になる）。
    // ここで高さを 0 にすると、表示に戻ったあとも 0 のまま残り、プレースホルダーが下にずれる。
    // 表示に戻って幅が付いたときに、下の ResizeObserver が測り直す
    if (!ta.isConnected || ta.clientWidth === 0) return;
    const cs = getComputedStyle(ta);
    for (const p of MIRROR_PROPS) mirror.style.setProperty(p, cs.getPropertyValue(p));
    mirror.style.width = `${ta.clientWidth}px`;
    const cssMax = parseFloat(cs.maxHeight);
    const limit = Number.isFinite(cssMax) ? Math.min(maxHeight, cssMax) : maxHeight;

    // キャレットの位置の行を取るために、キャレットの前後を分けて写す
    const pos = ta.selectionStart ?? text.length;
    const caret = document.createElement('span');
    caret.textContent = '​';
    mirror.replaceChildren(document.createTextNode(text.slice(0, pos)), caret, document.createTextNode(text.slice(pos) + '​'));

    const lineHeight = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.2;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const padBottom = parseFloat(cs.paddingBottom) || 0;
    const measured = mirror.scrollHeight;
    // 複製を測れなかった（0。レイアウトされていない瞬間）ときは、決めた高さを外して既定（rows=1）に任せる。
    // 0px を入れると、入力欄が潰れてプレースホルダーが下にずれる
    if (measured === 0) {
      ta.style.height = '';
      return;
    }
    // 少なくとも 1 行分の高さは保つ
    const full = Math.max(measured, Math.ceil(lineHeight + padTop + padBottom));
    ta.style.height = Math.min(full, limit) + 'px';

    // 内側でスクロールしているときは、フォーカスがあるあいだだけ、キャレットの行を見える位置に保つ
    if (full > limit && document.activeElement === ta) {
      // 複製の上端が、入力欄の上端と同じ座標（offsetTop は複製の内側の位置）
      const top = caret.offsetTop;
      if (top < ta.scrollTop + padTop) ta.scrollTop = top - padTop;
      else if (top + lineHeight > ta.scrollTop + ta.clientHeight - padBottom) ta.scrollTop = top + lineHeight - ta.clientHeight + padBottom;
    }
  }

  $effect(() => {
    void text;
    resize();
  });

  // 幅が変わったら測り直す（表示に戻った・ウィンドウの幅が変わった＝折り返しが変わる）。高さの変化では呼ばない（resize 自身が高さを変えるため）
  $effect(() => {
    if (!ta || typeof ResizeObserver === 'undefined') return;
    let lastWidth = ta.clientWidth;
    const ro = new ResizeObserver(() => {
      if (!ta || ta.clientWidth === lastWidth) return;
      lastWidth = ta.clientWidth;
      resize();
    });
    ro.observe(ta);
    return () => ro.disconnect();
  });

  function updateSuggest() {
    if (!ta) return;
    const s = findSuggestion(providers, text, ta.selectionStart);
    suggest = s && { ...s, index: 0 };
  }

  /** IME で変換中（compositionstart〜compositionend）か */
  let composing = false;
  /** 候補の選択か書式ボタンのために、こちらから入力欄のフォーカスを外している間 */
  let picking = false;

  // IME が打っている途中の文字（`:sa` の `sa` など）を変換中のまま値を書き換えると、
  // IME（とくに Android の Gboard）は変換中の文字を覚えたままなので、あとで確定したときに `:sa` が戻ってくる。
  // フォーカスを一度外すと、ブラウザが変換を今の文字のまま確定させ、IME にも入力のやり直し（restartInput）が伝わる。
  // Android は compositionstart が来ないまま変換中の範囲を作ることがあるので、いつも外す。
  // 呼んだ側が、同じ処理の中でフォーカスを戻す
  function letGoOfIme() {
    if (ta && (composing || pasteSource().android)) {
      picking = true;
      ta.blur();
      composing = false;
    }
  }

  function pick(it: SuggestItem) {
    if (!suggest || !ta) return;
    const start = suggest.start;
    letGoOfIme();
    // 確定で値やキャレットが変わることがあるので、外したあとの値から置き換える
    const value = ta.value;
    const next = applySuggestion(value, { start, end: Math.max(start, ta.selectionStart) }, it.insert);
    text = next.text;
    // フォーカスを戻す前に値を入れておく（IME が古い値を見ないように）
    ta.value = next.text;
    it.picked?.();
    suggest = null;
    oninput?.(text);
    // 同じ処理の中で戻すので、キーボードは閉じない
    ta.focus();
    ta.setSelectionRange(next.caret, next.caret);
    picking = false;
    // コマンド名のあとの引数の候補など、続けて出せるものがあれば出す
    updateSuggest();
  }

  function onkeydown(e: KeyboardEvent) {
    // IME 変換中の Enter は確定なので触らない
    if (e.isComposing || e.keyCode === 229) return;
    // 候補が出ているときは、上下・Enter・Tab・Esc を候補の操作に使う
    if (suggest && suggestList?.keydown(e)) return;
    // Enter の組み合わせごとの動作（送信・改行・なし）は設定（prefs.enterKeys）で決める
    const combo = enterComboOf(e);
    if (combo) {
      const action = prefs.enterKeys[combo];
      if (action === 'send') {
        e.preventDefault();
        onsubmit?.();
      } else if (action === 'none') {
        e.preventDefault();
      } else if (!insertsNewlineByDefault(combo) && ta) {
        // Ctrl+Enter・Alt+Enter はブラウザが改行を入れないので、自分で入れる
        e.preventDefault();
        insertNewline(ta);
      }
      return;
    }
    if (e.key === 'Escape' && oncancel) {
      e.preventDefault();
      oncancel();
      return;
    }
    if (e.key === 'ArrowUp' && text === '' && onarrowupempty) {
      e.preventDefault();
      onarrowupempty();
    }
  }

  function onpaste(e: ClipboardEvent) {
    const files = [...(e.clipboardData?.files ?? [])];
    if (files.length && onfiles) {
      e.preventDefault();
      onfiles(files);
      return;
    }
    // Linux の WebKitGTK は、画像のペーストで clipboardData.files が空になることがある。
    // 文字のペーストは今まで通り（テキストが入っているときは、ネイティブのクリップボードを見ない）
    if (onfiles && pasteSource().linuxDesktop && (e.clipboardData?.getData('text/plain') ?? '') === '') {
      void pasteNativeImage();
    }
  }

  async function pasteNativeImage() {
    try {
      const file = await readNativeClipboardImage();
      if (file && onfiles) onfiles([file]);
    } catch (e) {
      ui.toast(`画像を貼り付けられませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error');
    }
  }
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
          <!-- コマンドのアイコン。絵文字・アバターと同じ幅にそろえる -->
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
  <textarea
    class="message-input-textarea"
    bind:this={ta}
    bind:value={text}
    rows="1"
    {placeholder}
    {onkeydown}
    {onpaste}
    oninput={() => {
      updateSuggest();
      oninput?.(text);
    }}
    onclick={updateSuggest}
    onkeyup={(e) => {
      // キャレットのみを動かしたときも、補完を再表示する
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) updateSuggest();
    }}
    oncompositionstart={() => (composing = true)}
    oncompositionend={() => (composing = false)}
    onblur={() => {
      // 候補の選択のために外したときは、続けて表示する候補を閉じない
      if (!picking) setTimeout(() => (suggest = null), 150);
    }}
    enterkeyhint={prefs.enterKeys.enter === 'send' ? 'send' : 'enter'}
  ></textarea>
  <div class="message-input-mirror" bind:this={mirror} aria-hidden="true"></div>
</div>

<style>
  .message-input {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
  }
  .message-input-textarea {
    flex: 1;
    min-width: 0;
    resize: none;
    border: none;
    outline: none;
    background: transparent;
    padding: var(--space-4) var(--space-2);
    line-height: var(--lh-body);
    max-height: 40vh;
    scrollbar-width: thin;
  }
  /* 高さを測るための複製。高さ 0・はみ出し隠しで、見えず、レイアウトにも影響しない */
  .message-input-mirror {
    position: absolute;
    left: 0;
    top: 0;
    height: 0;
    overflow: hidden;
    visibility: hidden;
    pointer-events: none;
    white-space: pre-wrap;
    overflow-wrap: break-word;
  }
  .message-input-textarea::placeholder {
    color: var(--text-muted);
    opacity: 0.8;
  }
  /* 候補の見た目は .suggest-list（@3pino/design-system の components.css）。ここでは入力欄の上に出す位置だけを決める。
     基準は近くの position の付いた要素（ふつうは .message-input）。使う側が .message-input を static にすると、
     その外側の枠いっぱいに広げられる。左右のはみ出しは --message-input-suggest-inset で変えられる */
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
  /* コマンドの引数の書き方。候補の一覧と同じ位置に、小さく出す */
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
