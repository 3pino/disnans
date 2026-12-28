<script lang="ts">
  import { onMount } from 'svelte';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import Trash2 from '@lucide/svelte/icons/trash-2';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import StatusLine from '@3pino/ui-kit-web/StatusLine.svelte';
  import { deviceList } from '../lib/stores/deviceList.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import type { DeviceInfo } from '../lib/transport/device';

  // 設定の「デバイス」: 同じアカウントのデバイスの一覧と、古いデバイスの削除。名前は tailnet の名前。
  // このデバイス自身は削除できない（削除すると、このデバイスの設定が保存できなくなるため）。
  // 削除したデバイスの設定も消える。確認のあと1件ずつ消す。読み込みは設定を書かない。

  const fmt = new Intl.DateTimeFormat('ja-JP', { dateStyle: 'medium', timeStyle: 'short' });

  onMount(() => {
    void deviceList.load();
  });

  function when(ms: number): string {
    return fmt.format(new Date(ms));
  }

  /** 補足: このデバイスか、最後に使った日時（登録日時は出さない） */
  function meta(d: DeviceInfo): string {
    const parts: string[] = [];
    if (deviceList.isSelf(d.device_id)) parts.push('このデバイス');
    parts.push(`最終ログイン ${when(d.last_seen_at)}`);
    if (!d.has_prefs) parts.push('設定はまだありません');
    return parts.join(' · ');
  }

  async function remove(d: DeviceInfo) {
    const ok = await ui.confirm({
      title: `「${d.name}」を削除しますか？`,
      body: 'デバイスの設定も削除されます。元に戻せません。アプリを再起動すると再登録されます。',
      okLabel: '削除する',
      danger: true,
    });
    if (!ok) return;
    const done = await deviceList.remove(d.device_id);
    if (done) ui.toast(`「${d.name}」を削除しました`);
  }

  const busy = $derived(deviceList.loading || deviceList.busy !== null);
</script>

{#if deviceList.error}
  <StatusLine kind="error" class="device-list-settings-error">{deviceList.error}</StatusLine>
{/if}

<div class="device-list-settings-actions">
  <IconButton class="device-list-settings-refresh" label="一覧を更新" icon={RefreshCw} {busy} onclick={() => void deviceList.load()} />
</div>

{#if deviceList.loading && deviceList.items.length === 0}
  <Loader center />
{/if}

{#if !deviceList.loading && deviceList.items.length === 0 && !deviceList.error}
  <p class="muted device-list-settings-empty">デバイスはまだありません</p>
{/if}

{#each deviceList.items as d (d.device_id)}
  {@const self = deviceList.isSelf(d.device_id)}
  <SettingRow name={d.name} description={meta(d)} class="device-list-settings-row">
    {#snippet control()}
      {#if !self}
        <IconButton class="device-list-settings-delete" label="このデバイスを削除" disabled={busy} onclick={() => void remove(d)}>
          <Trash2 size={16} />
        </IconButton>
      {/if}
    {/snippet}
  </SettingRow>
{/each}

<style>
  :global(.device-list-settings-delete) {
    color: var(--danger);
  }
</style>
