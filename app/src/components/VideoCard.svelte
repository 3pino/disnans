<script lang="ts">
  import { flushSync } from 'svelte';
  import Film from '@lucide/svelte/icons/film';
  import FilePlay from '@lucide/svelte/icons/file-play';
  import { formatSize } from '../lib/format';
  import { keepPlace, scrollerOf } from '../lib/keepPlace';
  import { videoThumbs } from '../lib/videoThumb';
  import type { Thumb, VideoSize } from '../lib/videoThumbStore';

  // チャットの動画の添付。画像のように、動画の最初の 1 コマを出して、押すと拡大表示で再生する。
  // 枠の大きさは画像と同じに決める（置く側の画像の class を付ける）。動画の縦横の大きさはサムネイルを作ったときに分かり、
  // このデバイスに残すので、次からは最初からその形になる。分かるまでは 1280×720 の画像と同じ大きさにする
  let {
    href,
    name,
    size,
    mime = null,
    src,
    thumbKey,
    onplay,
    class: frameClass,
    imageClass,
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
    /** 置く場所の、画像の枠の class */
    class: string;
    /** 画像の大きさで枠の大きさが決まる場所（本文の埋め込み）では、その画像の class。動画の大きさの、空の canvas を中に置く */
    imageClass?: string;
  } = $props();

  /** サムネイルがこの時間までに出ないときに、アイコンを出す（手元にあるものは、アイコンを挟まずに出る） */
  const ICON_AFTER_MS = 200;
  const UNKNOWN: VideoSize = { width: 1280, height: 720 };

  let el = $state<HTMLAnchorElement>();
  let picture = $state<string | null>(null);
  let icon = $state(false);
  let made = $state<(VideoSize & { key: string }) | null>(null);
  const dims = $derived(made?.key === thumbKey ? made : (videoThumbs.size(thumbKey) ?? UNKNOWN));
  const ratio = $derived(dims.width / dims.height);

  $effect(() => {
    const target = el;
    const source = { url: src, size, key: thumbKey };
    let shown: string | null = null;
    let live = true;
    let ctl: AbortController | null = null;
    let io: IntersectionObserver | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (thumb: Thumb | null): void => {
      if (!live) return;
      clearTimeout(timer);
      if (!thumb) {
        icon = true;
        return;
      }
      picture = shown = URL.createObjectURL(thumb.picture);
      made = { key: source.key, width: thumb.width, height: thumb.height };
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
              (thumb) => {
                io?.disconnect();
                // 枠の大きさが変わっても、読んでいる位置は動かさない
                keepPlace(target, () => flushSync(() => show(thumb)));
              },
              () => {},
            );
          },
          // 一覧の外へ先読みするには、スクロールする箱を root にする（指定しないと、箱に切られて rootMargin が効かない）
          { root: scrollerOf(target), rootMargin: '200px' },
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
  class="video-card {frameClass}"
  style:--att-r={ratio}
  style:--att-h="{dims.height}px"
  style:aspect-ratio={imageClass ? undefined : ratio}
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
  {#if imageClass}
    <!-- 何も描かない。画像と同じ CSS で大きさが決まる。img と違い、大きさは読み込みを待たずに変わる -->
    <canvas class="video-card-shape {imageClass}" width={dims.width} height={dims.height} aria-hidden="true"></canvas>
  {/if}
  {#if picture}
    <img class="video-card-picture" src={picture} alt="" decoding="async" draggable="false" />
    <span class="video-card-mark"><Film size={18} /></span>
  {:else if icon}
    <span class="video-card-file">
      <FilePlay size={18} />
      <span class="video-card-name">{name}</span>
      <span class="video-card-size">{formatSize(size)}</span>
    </span>
  {/if}
</a>

<style>
  /* 大きさ・枠線・角は、置く側の画像の class が決める。極端に細長い動画は、印が入る大きさまで広げて、端を切る */
  .video-card {
    position: relative;
    min-height: 40px;
    color: var(--text);
    text-decoration: none;
    cursor: pointer;
  }
  .video-card:hover {
    border-color: var(--border-hover);
  }
  .video-card-shape {
    min-width: 40px;
    min-height: 40px;
  }
  /* 画像と同じく、枠をすべて埋める */
  .video-card-picture {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    object-fit: cover;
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
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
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
