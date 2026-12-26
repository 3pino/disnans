<script lang="ts">
  import FilePlay from '@lucide/svelte/icons/file-play';
  import { formatSize } from '../lib/format';
  import { videoThumbs } from '../lib/videoThumb';

  // チャットの動画の添付。画像のように、動画の最初の 1 コマを出して、押すと拡大表示で再生する。
  // 枠の大きさは動画を読む前から決まる（4:3。動画の寸法は分からないため）。あとから大きさは変わらない
  let {
    href,
    name,
    size,
    mime = null,
    src,
    thumbKey,
    onplay,
  }: {
    /** ドラッグに使う URL */
    href: string;
    name: string;
    size: number;
    mime?: string | null;
    /** 動画を読む URL */
    src: string;
    /** 中身を表す名前（同じなら、作ったサムネイルを使う） */
    thumbKey: string;
    onplay: () => void;
  } = $props();

  /** サムネイルがこの時間までに出ないときに、アイコンを出す（手元にあるものは、アイコンを挟まずに出る） */
  const ICON_AFTER_MS = 200;

  let el = $state<HTMLAnchorElement>();
  let picture = $state<string | null>(null);
  let icon = $state(false);

  $effect(() => {
    const target = el;
    const source = { url: src, size, key: thumbKey };
    let shown: string | null = null;
    let live = true;
    let ctl: AbortController | null = null;
    let io: IntersectionObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (made: Blob | null): void => {
      if (!live) return;
      clearTimeout(timer);
      if (made) picture = shown = URL.createObjectURL(made);
      else icon = true;
    };
    picture = null;
    icon = false;

    const held = videoThumbs.held(source.key);
    if (held !== undefined) show(held);
    else {
      timer = setTimeout(() => (icon = true), ICON_AFTER_MS);
      // 画面に近づいたら作り、順番が来る前に離れたら取りやめる
      if (target && typeof IntersectionObserver !== 'undefined') {
        io = new IntersectionObserver(
          (entries) => {
            if (!entries[entries.length - 1].isIntersecting) {
              ctl?.abort();
              ctl = null;
              return;
            }
            if (ctl) return;
            ctl = new AbortController();
            videoThumbs.get(source, ctl.signal).then(
              (made) => {
                io?.disconnect();
                show(made);
              },
              () => {},
            );
          },
          { rootMargin: '200px' },
        );
        io.observe(target);
      }
    }
    return () => {
      live = false;
      clearTimeout(timer);
      ctl?.abort();
      io?.disconnect();
      if (shown) URL.revokeObjectURL(shown);
    };
  });
</script>

<a
  bind:this={el}
  class="video-card"
  {href}
  download={name}
  target="_blank"
  rel="noopener"
  title={name}
  aria-label="{name} を開く"
  data-drag-url={href}
  data-drag-name={name}
  data-drag-mime={mime}
  data-drag-size={size}
  onclick={(ev) => {
    ev.preventDefault();
    onplay();
  }}
>
  {#if picture}
    <img class="video-card-picture" src={picture} alt="" decoding="async" draggable="false" />
    <span class="video-card-mark"><FilePlay size={18} /></span>
  {:else if icon}
    <span class="video-card-file">
      <FilePlay size={18} />
      <span class="video-card-name">{name}</span>
      <span class="video-card-size">{formatSize(size)}</span>
    </span>
  {/if}
</a>

<style>
  /* 1 枚のときの画像の長辺の上限を幅にした 4:3（高さは --chat-image-max-height まで）。
     横一列の中では、置く側が --video-height を行の高さにする */
  .video-card {
    --video-height: min(calc(var(--chat-image-single-max) * 0.75), var(--chat-image-max-height));
    position: relative;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: calc(var(--video-height) * 4 / 3);
    max-width: 100%;
    aspect-ratio: 4 / 3;
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
    color: var(--text);
    text-decoration: none;
    vertical-align: top;
  }
  .video-card:hover {
    border-color: var(--border-hover);
  }
  .video-card-picture {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  /* 画像と見分ける、動画の印（押すと再生） */
  .video-card-mark {
    position: absolute;
    left: var(--space-3);
    bottom: var(--space-3);
    display: flex;
    padding: var(--space-2);
    border-radius: var(--radius-sm);
    background: rgb(0 0 0 / 0.55);
    color: #fff;
  }
  .video-card-file {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-2);
    max-width: 100%;
    padding: var(--space-4);
    font-size: var(--fs-base);
  }
  .video-card-name {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .video-card-size {
    color: var(--text-muted);
    font-size: var(--fs-sm);
  }
</style>
