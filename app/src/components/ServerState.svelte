<script lang="ts">
  import { onMount } from 'svelte';
  import ConnectionState from '@3pino/app-kit-web/pinohub/ConnectionState.svelte';
  import { CONNECTING } from '@3pino/app-kit-web/pinohub';
  import { BANNER_SHOW_MS, openPinohub } from '../lib/connection';
  import { pinohubServer } from '../lib/stores/pinohubServer.svelte';

  // サーバーにつながる前の画面の中央の状態: Pinohub から分かる原因（未インストール・停止中・未設定など）か「接続中」。
  // 開いた直後は、何も出さない（すぐ接続できるときに、ちらつかせない）
  let waited = $state(false);
  onMount(() => {
    const timer = setTimeout(() => (waited = true), BANNER_SHOW_MS);
    return () => clearTimeout(timer);
  });
  const view = $derived(pinohubServer.blocked ?? CONNECTING);
</script>

{#if waited}
  <ConnectionState {view} onaction={() => void openPinohub()} />
{/if}
