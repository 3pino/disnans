<script lang="ts">
  import ConfirmDialog from '@3pino/app-kit-web/shell/ConfirmDialog.svelte';
  import { ui } from '../lib/stores/ui.svelte';
</script>

<ConfirmDialog request={ui.confirmReq} />
