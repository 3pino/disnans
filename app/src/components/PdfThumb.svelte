<script lang="ts">
  import FileText from '@lucide/svelte/icons/file-text';
  import ViewerPdfThumb from '@3pino/viewer-kit-web/viewers/PdfThumb.svelte';
  import { serverPdfThumbUrl } from '../lib/sharedUrls';

  // PDF の 1 ページ目のサムネイル。サーバーが作ったもの（アップロードのとき・頼まれたとき）を先に使い、
  // 無い・読めないとき（古いサーバー・サーバーが描けなかった PDF）だけ、この画面で描く（@3pino/viewer-kit-web の PdfThumb）。
  // 一覧に PDF が並んでも、この画面では pdf.js を動かさずに済む
  let { url, key }: { url: string; key: string } = $props();

  const server = $derived(serverPdfThumbUrl(url));
  /** サーバーのサムネイルが読めなかった URL（別のファイルに替わったら、また試す） */
  let failed = $state<string | null>(null);
  let loaded = $state(false);

  $effect(() => {
    // 別のファイルになったら、読み込みの状態を戻す
    void server;
    loaded = false;
  });
</script>

{#if server && failed !== server}
  <span class="pdf-thumb">
    {#if !loaded}<FileText size={64} />{/if}
    <img class:pending={!loaded} src={server} alt="" decoding="async" loading="lazy" onload={() => (loaded = true)} onerror={() => (failed = server)} />
  </span>
{:else}
  <ViewerPdfThumb {url} {key} />
{/if}

<style>
  /* 枠いっぱいの箱。画像は欠けないよう、全体を枠に収める。読み込むまでは、ファイルの絵を出す */
  .pdf-thumb {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 100%;
    height: 100%;
  }
  .pdf-thumb img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }
  .pdf-thumb img.pending {
    position: absolute;
    inset: 0;
    opacity: 0;
  }
</style>
