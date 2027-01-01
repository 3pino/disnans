<script lang="ts">
  import CallBar from './CallBar.svelte';
  import PluginStatusBar from './PluginStatusBar.svelte';
  import { call } from '../lib/call/instance.svelte';
  import { ui } from '../lib/stores/ui.svelte';

</script>

<div class="top-slot" role="region" aria-label="上部のバー">
  <!-- 通話の画面が見えているときは、同じ内容がそこに出ているので上のバーは出さない（全画面の view に隠れているときは出す） -->
  {#if call.visible && !ui.callScreenShown}<CallBar />{/if}
  {#if !ui.callScreenShown}<PluginStatusBar />{/if}
</div>

<style>
  .top-slot {
    flex: none;
    min-width: 0;
  }
  /* 中身があるときだけ、ステータスバー（Android の edge-to-edge）の分の余白を取る */
  .top-slot:has(:global(.call-bar, .plugin-status-item > :not(:empty))) {
    padding-top: env(safe-area-inset-top);
    background: var(--surface);
  }
</style>
