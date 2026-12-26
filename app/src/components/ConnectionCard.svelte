<script lang="ts">
  import WifiOff from '@lucide/svelte/icons/wifi-off';
  import ConnectionState from '@3pino/app-kit-web/pinohub/ConnectionState.svelte';
  import { outage } from '../lib/stores/outage.svelte';

  // 設定の「接続」: 切れている間の原因・経路と、利用者ができる操作か管理者への問い合わせ
</script>

{#if outage.stage === 'short' || outage.stage === 'long'}
  <div class="connection-card-wrap" class:connection-card-wait={outage.shown.view.busy}>
    {#if !outage.shown.view.busy}<WifiOff size={18} class="connection-card-icon" />{/if}
    <ConnectionState class="connection-card" view={outage.shown.view} onaction={() => outage.act()} />
  </div>
{/if}

<style>
  .connection-card-wrap {
    position: relative;
  }
  .connection-card-wrap :global(.connection-card-icon) {
    position: absolute;
    top: var(--space-5);
    left: var(--space-6);
    color: var(--warning);
  }
  /* 画面の中央の表示と同じ部品を、節の中のカードの形にする */
  .connection-card-wrap :global(.connection-state.connection-card) {
    flex: none;
    height: auto;
    align-items: flex-start;
    gap: var(--space-4);
    padding: var(--space-5) var(--space-6);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .connection-card-wrap :global(.connection-state.connection-card h2) {
    font-size: var(--fs-base);
    line-height: 18px;
    color: var(--warning);
    text-align: left;
  }
  .connection-card-wrap:not(.connection-card-wait) :global(.connection-state.connection-card h2) {
    padding-left: calc(18px + var(--space-3));
  }
  .connection-card-wrap :global(.connection-state.connection-card p) {
    margin-top: 0;
    text-align: left;
  }
  .connection-card-wrap :global(.connection-state.connection-card ol) {
    max-width: none;
  }
</style>
