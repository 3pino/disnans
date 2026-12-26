<script lang="ts">
  import { untrack } from 'svelte';
  import FileIcon from '@lucide/svelte/icons/file';
  import FilePlay from '@lucide/svelte/icons/file-play';
  import FileX from '@lucide/svelte/icons/file-x';
  import Folder from '@lucide/svelte/icons/folder';
  import Download from '@lucide/svelte/icons/download';
  import RotateCw from '@lucide/svelte/icons/rotate-cw';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import { client } from '../lib/stores/client.svelte';
  import { sharedIndex } from '../lib/stores/sharedIndex.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import { deletedAttachmentNames, fileLinkView, linkPath } from '../lib/fileLink';
  import { formatSize } from '../lib/format';
  import { interceptDownload } from '../lib/download';
  import { parentOf } from '../lib/sharedPath';
  import { chatGallery } from '../lib/chatGallery';
  import { linkOpener } from '../lib/linkOpener.svelte';
  import { textLightboxItem, videoLightboxItem } from '../lib/viewers';

  // 本文のファイルリンク（`[別名](パス)`）と埋め込み（`![…](パス)`）。どちらも共有フォルダのパスを今の一覧と突き合わせて表す。
  // 見た目は仮（利用者の確認を取る）。判断の仕様は lib/fileLink.ts
  let { path: rawPath, alias, embed }: { path: string; alias: string | null; embed: boolean } = $props();
  // `/` を含まない名前は添付（`attachments/名前`）。送信の途中の本文（`![[名前]]`）もここで引ける
  const path = $derived(linkPath(rawPath));

  // 一覧が手元になければ読む（files.changed で捨てられたら、ここで読み直す）
  // 読めなかった一覧は、時間が経てば読み直す（ensure が判断する。一時的な失敗が再読み込みまで続かないように）
  $effect(() => {
    const dir = parentOf(path);
    const st = sharedIndex.state(dir);
    if (st === undefined || st.kind === 'error') untrack(() => sharedIndex.ensure(dir));
  });

  const deleted = $derived(deletedAttachmentNames(client.timeline().messages));
  const view = $derived(fileLinkView({ path, alias, embed }, sharedIndex.file(path), deleted));

  // 一覧に無いと出たら、この項目につき 1 回だけ、一覧を読み直させる（取りこぼした files.changed でキャッシュが古いままでも、直る。
  // 読み直しても無ければ、本当に無い。読み続けない）
  let rechecked = false;
  $effect(() => {
    if (view.kind !== 'missing' || rechecked) return;
    rechecked = true;
    untrack(() => sharedIndex.recheck(parentOf(path)));
  });

  /** 埋め込みの画像が読めなかった（消えた・取れない） */
  let broken = $state(false);

  /** 動画は、画像と同じ拡大表示で再生する（前後は、チャットの画像と動画） */
  function openVideo(name: string, src: string): void {
    ui.openLightbox(videoLightboxItem(name, src), chatGallery);
  }
</script>

{#snippet content()}
{#if view.kind === 'pending'}
  <span class="file-link file-link-pending">{view.text}</span>
{:else if view.kind === 'missing' || (view.kind === 'embedImage' && broken)}
  <span class="file-link file-link-missing" role="note">見つからないファイル{view.kind === 'missing' ? `（${view.text}）` : ''}</span>
{:else if view.kind === 'unreadable'}
  <span class="file-link file-link-missing" role="note">読み込めませんでした（{view.text}）</span>
  <IconButton class="file-link-reload" label="再読み込み" onclick={() => sharedIndex.invalidate(parentOf(path))}><RotateCw size={14} /></IconButton>
{:else if view.kind === 'deleted'}
  <span class="file-link file-link-deleted" role="note"><FileX size={14} />削除されたファイル（{view.name}）</span>
{:else if view.kind === 'folder'}
  <span class="file-link-folder"><Folder size={14} />{view.text}</span>
{:else if view.kind === 'link'}
  <a
    class="file-link inline-link"
    href={view.href}
    download={view.name}
    target="_blank"
    rel="noopener"
    onclick={(ev) => {
      // プラグインが「開く」を登録していれば、そちらへ（登録が無ければ、いつもどおり）
      const open = linkOpener();
      if (open) {
        ev.preventDefault();
        open(path, alias);
        return;
      }
      // 文字のファイルは拡大表示で（色付き）。保存はそこのボタンから
      const item = textLightboxItem(view.name, view.href);
      if (item) {
        ev.preventDefault();
        ui.openLightbox(item);
        return;
      }
      interceptDownload(ev, { url: view.href, name: view.name });
    }}>{view.text}</a
  >
{:else if view.kind === 'image'}
  <button type="button" class="file-link file-link-button" onclick={() => ui.openLightbox({ src: view.src, alt: view.alt, downloadUrl: view.src }, chatGallery)}>{view.text}</button>
{:else if view.kind === 'video'}
  <button type="button" class="file-link file-link-button file-link-video" onclick={() => openVideo(view.name, view.src)}>{view.text}</button>
{:else if view.kind === 'embedImage'}
  <button
    type="button"
    class="file-link-embed-image"
    aria-label="{view.alt} を開く"
    data-drag-url={view.src}
    data-drag-name={view.alt}
    onclick={() => ui.openLightbox({ src: view.src, alt: view.alt, downloadUrl: view.src }, chatGallery)}
  >
    <img class="file-link-embed-image-img" src={view.src} alt={view.alt} loading="lazy" decoding="async" onerror={() => (broken = true)} />
  </button>
{:else if view.kind === 'embedVideo'}
  <!-- サムネイルは出さない（動画を読まないと作れない）。押すまで、動画は読まない -->
  <a
    class="file-link-card"
    href={view.href}
    download={view.name}
    target="_blank"
    rel="noopener"
    data-drag-url={view.href}
    data-drag-name={view.name}
    data-drag-size={view.size}
    onclick={(ev) => {
      ev.preventDefault();
      openVideo(view.name, view.src);
    }}
  >
    <FilePlay size={18} />
    <span class="file-link-card-name">{view.name}</span>
    <span class="file-link-card-size">{formatSize(view.size)}</span>
  </a>
{:else if view.kind === 'embedFile'}
  <a
    class="file-link-card"
    href={view.href}
    download={view.name}
    target="_blank"
    rel="noopener"
    data-drag-url={view.href}
    data-drag-name={view.name}
    data-drag-size={view.size}
    onclick={(ev) => {
      const item = textLightboxItem(view.name, view.href);
      if (item) {
        ev.preventDefault();
        ui.openLightbox(item);
        return;
      }
      interceptDownload(ev, { url: view.href, name: view.name });
    }}
  >
    <FileIcon size={18} />
    <span class="file-link-card-name">{view.name}</span>
    <span class="file-link-card-size">{formatSize(view.size)}</span>
    <Download size={16} />
  </a>
{/if}
{/snippet}

{@render content()}

<style>
  .file-link-pending,
  .file-link-missing,
  .file-link-deleted,
  .file-link-folder {
    display: inline-flex;
    align-items: center;
    gap: var(--space-2);
    color: var(--text-muted);
  }
  .file-link-deleted,
  .file-link-missing {
    font-style: italic;
  }
  :global(.file-link-reload) {
    vertical-align: middle;
  }
  .file-link-button {
    padding: 0;
    border: 0;
    background: none;
    color: var(--accent);
    font: inherit;
    text-decoration: underline;
    cursor: zoom-in;
  }
  .file-link-video {
    cursor: pointer;
  }
  .file-link-embed-image {
    display: inline-block;
    max-width: 100%;
    padding: 0;
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    overflow: hidden;
    background: var(--surface-2);
    vertical-align: top;
    cursor: zoom-in;
  }
  .file-link-embed-image-img {
    display: block;
    max-width: 100%;
    /* 全デバイス共通。高さの上限はテーマの変数（添付の画像と同じ）。幅の最大はそのまま */
    max-height: min(var(--chat-image-single-max), var(--chat-image-max-height));
    object-fit: contain;
  }
  .file-link-card {
    display: inline-flex;
    align-items: center;
    gap: var(--space-4);
    max-width: 100%;
    padding: var(--space-4) var(--space-6);
    border-radius: var(--radius-sm);
    border: 1px solid var(--border);
    background: var(--surface);
    color: var(--text);
    text-decoration: none;
    font-size: var(--fs-base);
  }
  .file-link-card:hover {
    border-color: var(--border-hover);
  }
  .file-link-card-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }
  .file-link-card-size {
    color: var(--text-muted);
    font-size: var(--fs-sm);
    flex: none;
  }
</style>
