<script lang="ts">
  import { onMount } from 'svelte';
  import LightboxView from '@3pino/viewer-kit-web/viewers/LightboxView.svelte';
  import { defaultViewers } from '@3pino/viewer-kit-web/viewers';
  import { interceptDownload } from '../lib/download';
  import { attachmentActionText } from '../lib/fileLink';
  import { ui } from '../lib/stores/ui.svelte';
  import { onWindowClosed } from '../lib/windowClosed';

  // 写真・動画・ファイルの拡大表示。表示そのもの（前後の切り替え・ビューアー・ツールバー・デバイスの安全域）は土台（@3pino/viewer-kit-web）が受け持ち、
  // ここは ui.lightbox（いま見ている 1 件）と一覧をつなぎ、保存（Tauri では直接）と読めなかったときの文を disnans のものにする

  // 動画を見たままウィンドウを閉じたら、拡大表示も閉じる（読み込みと音を止める）
  onMount(() =>
    onWindowClosed(() => {
      if (ui.lightbox?.kind === 'video') ui.lightbox = null;
    }),
  );

  // 開いた元のボタンにフォーカスが残ると、Space が動画の再生・一時停止ではなく、そのボタンを押すことになる
  $effect(() => {
    if (ui.lightbox?.kind !== 'video') return;
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && !focused.closest('.lightbox')) focused.blur();
  });
</script>

<LightboxView
  item={ui.lightbox}
  gallery={ui.lightboxGallery}
  viewers={defaultViewers}
  ondownload={(ev, item) => interceptDownload(ev, { url: item.downloadUrl, name: item.alt })}
  errorText={attachmentActionText}
  onchange={(i) => (ui.lightbox = i)}
  onclose={() => (ui.lightbox = null)}
/>
