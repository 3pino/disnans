<script lang="ts">
  // The format buttons of a message input (Android). Put at the end of the box of the input, they take a line under the text
  // while it is written in, apart from it by the height of a selection handle (development/design/composer.md).
  // A press leaves the focus in the input, so the keyboard, the cursor and the selection stay
  import { onMount } from 'svelte';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Bold from '@lucide/svelte/icons/bold';
  import Italic from '@lucide/svelte/icons/italic';
  import Strikethrough from '@lucide/svelte/icons/strikethrough';
  import Superscript from '@lucide/svelte/icons/superscript';
  import Subscript from '@lucide/svelte/icons/subscript';
  import Code from '@lucide/svelte/icons/code';
  import TextQuote from '@lucide/svelte/icons/text-quote';
  import List from '@lucide/svelte/icons/list';
  import ListOrdered from '@lucide/svelte/icons/list-ordered';
  import Highlighter from '@lucide/svelte/icons/highlighter';
  import SquareCode from '@lucide/svelte/icons/square-code';
  import type { ComposerFormat } from '../lib/composer/format';

  let {
    onformat,
    active = null,
  }: {
    onformat: (format: ComposerFormat) => void;
    /** The format that is on with nothing to see it by: superscript or subscript at the cursor of the rich input */
    active?: ComposerFormat | null;
  } = $props();

  // The ones used most come first: a narrow screen scrolls to the last ones
  const BUTTONS = [
    { format: 'bold', label: '太字', icon: Bold },
    { format: 'italic', label: '斜体', icon: Italic },
    { format: 'strike', label: '取り消し線', icon: Strikethrough },
    { format: 'sup', label: '上付き', icon: Superscript },
    { format: 'sub', label: '下付き', icon: Subscript },
    { format: 'code', label: 'コード', icon: Code },
    { format: 'quote', label: '引用', icon: TextQuote },
    { format: 'bulletList', label: '箇条書き', icon: List },
    { format: 'orderedList', label: '番号付きリスト', icon: ListOrdered },
    { format: 'highlight', label: 'マーカー', icon: Highlighter },
    { format: 'codeBlock', label: 'コードブロック', icon: SquareCode },
  ] as const;

  let bar: HTMLDivElement | undefined = $state();
  let shown = $state(false);

  onMount(() => {
    const box = bar!.parentElement!;
    const inInput = (el: EventTarget | null) => el instanceof Element && el.closest('.message-input') !== null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Not at once: the tap that moved the focus is still going on, and it is lost when the layout moves under the finger
    const later = (ms: number, run: () => void) => {
      clearTimeout(timer);
      timer = setTimeout(run, ms);
    };
    const focusin = (e: FocusEvent) => {
      if (inInput(e.target)) later(0, () => (shown = true));
      // on another button of the box (send, +): the bar stays as it is
      else clearTimeout(timer);
    };
    const focusout = () => later(150, () => (shown = shown && box.contains(document.activeElement)));
    box.addEventListener('focusin', focusin);
    box.addEventListener('focusout', focusout);
    shown = box.contains(document.activeElement) && inInput(document.activeElement);
    return () => {
      clearTimeout(timer);
      box.removeEventListener('focusin', focusin);
      box.removeEventListener('focusout', focusout);
    };
  });
</script>

<!-- svelte-ignore a11y_interactive_supports_focus, a11y_no_noninteractive_element_interactions -->
<div
  bind:this={bar}
  class="format-bar scroll-x"
  class:format-bar-shown={shown}
  role="toolbar"
  aria-label="書式"
  onmousedown={(e) => e.preventDefault()}
>
  {#each BUTTONS as b (b.format)}
    <IconButton label={b.label} icon={b.icon} active={b.format === active} aria-pressed={b.format === active || undefined} onclick={() => onformat(b.format)} />
  {/each}
</div>

<style>
  .format-bar {
    display: none;
    flex-basis: 100%;
    min-width: 0;
    gap: var(--space-1);
    /* Android の選択ハンドル（本文の行の下に出る）と重ならない間隔。選んでいない間も空けておき、選んだ瞬間にボタンも本文も動かないようにする。
       ボタン列の内側の余白なので、ここを押してもフォーカスとキーボードは残る */
    padding-top: var(--format-bar-clearance, 24px);
    scrollbar-width: none;
    -webkit-user-select: none;
    user-select: none;
  }
  .format-bar-shown {
    display: flex;
  }
  /* 並べきれない分は、縮めずに横スクロール */
  .format-bar > :global(*) {
    flex: none;
  }
</style>
