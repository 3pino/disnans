<script lang="ts">
  import ConnectionState from '@3pino/app-kit-web/pinohub/ConnectionState.svelte';
  import { outage } from '../lib/stores/outage.svelte';

</script>

{#if outage.stage === 'short' || outage.stage === 'long'}
  <ConnectionState view={outage.shown.view} onaction={() => outage.act()} />
{/if}
