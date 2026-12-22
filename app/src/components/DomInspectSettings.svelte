<script lang="ts">
  import { onMount } from 'svelte';
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import Toggle from '@3pino/ui-kit-web/Toggle.svelte';
  import { getDomInspectStatus, isDesktopDomInspectSupported, setDomInspectEnabled } from '../lib/domInspectBridge';
  import { ui } from '../lib/stores/ui.svelte';

  // Permission for `disnans dom` (desktop only). The app holds the state and does not save it
  const supported = isDesktopDomInspectSupported();
  const NAME = 'CLI からの DOM 取得';
  let enabled = $state(false);
  let busy = $state(true);

  const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

  onMount(() => {
    if (!supported) return;
    void getDomInspectStatus()
      .then((status) => (enabled = status.enabled))
      .catch((e) => ui.toast(`DOM 取得の状態を読めませんでした: ${reason(e)}`, 'error'))
      .finally(() => (busy = false));
  });

  async function change(next: boolean) {
    busy = true;
    try {
      enabled = (await setDomInspectEnabled(next)).enabled;
    } catch (e) {
      enabled = !next;
      ui.toast(`DOM 取得の設定を変更できませんでした: ${reason(e)}`, 'error');
    } finally {
      busy = false;
    }
  }
</script>

{#if supported}
  <SettingRow
    name={NAME}
    description="このデバイスの CLI（disnans dom）から画面の HTML を読み取り専用で取得します。画面に表示中のメッセージ本文も含まれます。アプリ終了時に自動でオフに戻ります。"
  >
    {#snippet control()}
      <Toggle bind:checked={enabled} label={NAME} disabled={busy} onchange={(next) => void change(next)} />
    {/snippet}
  </SettingRow>
{/if}
