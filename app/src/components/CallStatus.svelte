<script lang="ts">
  import AudioLines from '@lucide/svelte/icons/audio-lines';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import { call } from '../lib/call/instance.svelte';

  // 通話のバーと通話の画面の、状態のアイコンと文字。参加の返事を待つ間と、接続が切れている間は Loader
  let { size }: { size: number } = $props();

  const again = $derived(call.joined && call.linkDown);
</script>

{#if again}
  <Loader {size} label="" />再接続中
{:else if call.pending}
  <Loader {size} label="参加中" />通話
{:else}
  <AudioLines {size} />{call.joined ? '通話中' : '通話'}
{/if}
