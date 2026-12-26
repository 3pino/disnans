<script lang="ts">
  import ConnectionState from '@3pino/app-kit-web/pinohub/ConnectionState.svelte';
  import { outage } from '../lib/stores/outage.svelte';

  // サーバーにつながる前の画面の中央の状態: 原因・経路・操作か「接続中」。開いた直後は、何も出さない
</script>

{#if outage.stage === 'short' || outage.stage === 'long'}
  <ConnectionState view={outage.shown.view} onaction={() => outage.act()} />
{/if}
