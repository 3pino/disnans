<script lang="ts">
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import Toggle from '@3pino/ui-kit-web/Toggle.svelte';
  import { isDevCliSupported, setDevCliEnabled } from '../lib/devCliBridge';
  import { devCli } from '../lib/stores/devCli.svelte';
  import { ui } from '../lib/stores/ui.svelte';

  // The switch of `disnans dev` (desktop only). Not saved anywhere: it is off again after exit
  const supported = isDevCliSupported();
  const NAME = '開発者 CLI';
  let checked = $state(false);
  let busy = $state(false);

  // The tray menu changes the same state
  $effect(() => {
    checked = devCli.enabled;
  });

  async function change(next: boolean) {
    busy = true;
    try {
      // Stays off when the user cancels the native confirmation
      devCli.enabled = (await setDevCliEnabled(next)).enabled;
    } catch (e) {
      ui.toast(`開発者 CLI の設定を変更できませんでした: ${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      checked = devCli.enabled;
      busy = false;
    }
  }
</script>

{#if supported}
  <SettingRow
    name={NAME}
    description="オンの間は、このデバイスで動くあなたの他のプログラムが、Disnans を自由に操作し、内容を読めます。アプリを終了すると自動でオフに戻ります。"
  >
    {#snippet control()}
      <Toggle bind:checked label={NAME} disabled={busy} onchange={(next) => void change(next)} />
    {/snippet}
  </SettingRow>
{/if}
