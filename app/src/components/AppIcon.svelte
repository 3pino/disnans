<script lang="ts">
  import '../lib/icons.svelte';
  import Icon from '@3pino/ui-kit-web/Icon.svelte';

  // icon.svg と同じ形。stroke は currentColor なので文字色で着色される
  let { size = 24 }: { size?: number } = $props();
</script>

<Icon icon="disnans-logo" {size} />
