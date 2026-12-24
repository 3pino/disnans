<script lang="ts">
  import { tick } from 'svelte';
  import Settings from '@lucide/svelte/icons/settings';
  import Upload from '@lucide/svelte/icons/upload';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import FolderSearch from '@lucide/svelte/icons/folder-search';
  import CircleAlert from '@lucide/svelte/icons/circle-alert';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import SettingRow from '@3pino/ui-kit-web/SettingRow.svelte';
  import StatusLine from '@3pino/ui-kit-web/StatusLine.svelte';
  import TextInput from '@3pino/ui-kit-web/TextInput.svelte';
  import Toggle from '@3pino/ui-kit-web/Toggle.svelte';
  import { pluginHost, type PluginEntry } from '../lib/plugins/host.svelte';
  import { devFolderSupported } from '../lib/plugins/dev';
  import { localHashes, updatePlugin } from '../lib/plugins/deliver';
  import { hasPluginUpdate, pluginUpdateText } from '../lib/plugins/update';
  import { ui } from '../lib/stores/ui.svelte';

  // 設定の「プラグイン」セクション: 配布済み・開発中の一覧、開発用フォルダ（PC 版）
  // テーマの一覧は「外観」（ThemeSettings）。開発用フォルダは、テーマにも使う。
  // 一覧の各行の右側は「アップデート（あるときだけ）・有効/無効・設定（歯車）」。歯車から開く、プラグインごとの画面（PluginSettingsPage）に、設定タブと「配布と削除」を置く

  const entries = $derived(pluginHost.entries);
  const devSupported = devFolderSupported();

  /** 開発中のものの中身のハッシュ（ID ごと）。配布済みと中身が同じか比べる。一覧が変わるたびに計算し直す */
  let hashes = $state<Record<string, string | null>>({});
  $effect(() => {
    const list = entries;
    let stale = false;
    void localHashes(list).then((h) => {
      if (!stale) hashes = h;
    });
    return () => {
      stale = true;
    };
  });

  // svelte-ignore state_referenced_locally
  let devDir = $state(pluginHost.devDir);
  /** 配布の最中か（行の操作の名前） */
  let busy = $state<string | null>(null);
  /** 設定画面を開いたときの、一覧のスクロール位置と歯車のボタン（戻ったときに元へ戻す） */
  let returnTo: { scroller: Element | null; top: number; button: HTMLElement } | null = null;

  function nameOf(e: PluginEntry): string {
    return e.manifest?.name ?? e.id;
  }

  function message(err: unknown): string {
    return err instanceof Error ? err.message : String(err);
  }

  /** 行の右のアップデートボタン。配布の最中は他の操作を止める */
  async function doUpdate(e: PluginEntry) {
    busy = e.id;
    try {
      await updatePlugin(e);
    } finally {
      busy = null;
    }
  }

  function openSettings(e: PluginEntry, ev: MouseEvent) {
    const button = ev.currentTarget as HTMLElement;
    const scroller = button.closest('.scroll');
    returnTo = { scroller, top: scroller?.scrollTop ?? 0, button };
    ui.openPluginSettings(e.id);
  }

  // 設定画面から一覧に戻ったら、スクロール位置と歯車のボタンへのフォーカスを戻す
  $effect(() => {
    if (ui.pluginSettings !== null || !returnTo) return;
    const r = returnTo;
    returnTo = null;
    void tick().then(() => {
      if (r.scroller) r.scroller.scrollTop = r.top;
      if (r.button.isConnected) r.button.focus({ preventScroll: true });
    });
  });

  function saveDevDir(ev: SubmitEvent) {
    ev.preventDefault();
    pluginHost.setDevDir(devDir);
  }

  /** フォルダを選ぶダイアログ（PC 版）。選んだらそのまま設定する */
  async function browseDevDir() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog');
      const picked = await open({ directory: true, multiple: false, defaultPath: devDir.trim() || undefined, title: '開発用フォルダを選択' });
      if (typeof picked !== 'string') return;
      devDir = picked;
      pluginHost.setDevDir(picked);
    } catch (err) {
      ui.toast(`フォルダを選択できませんでした: ${message(err)}`, 'error');
    }
  }
</script>

{#if pluginHost.serverError}
  <StatusLine kind="error" icon={CircleAlert}>{pluginHost.serverError}</StatusLine>
{/if}

{#if entries.length === 0}
  <p class="muted plugin-settings-empty">プラグインはまだありません。</p>
{/if}

{#each entries as e (e.id)}
  {@const m = e.manifest}
  {@const canUpdate = hasPluginUpdate(e, hashes[e.id] ?? null)}
  <div class="plugin-settings-item" class:plugin-settings-item-off={!e.enabled}>
    <SettingRow name={nameOf(e)} description={m?.description || undefined} icon={e.icon} class="plugin-settings-row">
      {#snippet control()}
        <div class="plugin-settings-controls">
          {#if canUpdate}
            <IconButton
              class="plugin-settings-update"
              label="{nameOf(e)} のアップデートを配布"
              title="アップデートを配布: {pluginUpdateText(e)}"
              disabled={busy !== null || !!e.dev?.error}
              onclick={() => doUpdate(e)}
            >
              <Upload size={16} />
            </IconButton>
          {/if}
          {#if e.core}
            <span class="plugin-settings-core muted">本体に同梱</span>
          {:else}
            <Toggle checked={e.enabled} label="{nameOf(e)} を有効にする" onchange={(on) => pluginHost.setEnabled(e.id, on)} />
          {/if}
          {#if e.hasSettings || e.dev || e.server}
            <Button
              variant="ghost"
              icon={Settings}
              label="{nameOf(e)} の設定"
              title="設定"
              class="plugin-settings-open"
              onclick={(ev) => openSettings(e, ev)}
            />
          {/if}
        </div>
      {/snippet}
    </SettingRow>
    <div class="muted plugin-settings-meta">
      {#if m}<span class="plugin-settings-version">v{m.version}</span>{/if}
      {#if m?.author}<span>{m.author}</span>{/if}
      <span class="plugin-settings-id selectable">{e.id}</span>
      {#if e.dev}
        <span class="plugin-settings-tag plugin-settings-tag-dev">開発中{e.server ? '（配布済みより優先）' : ''}</span>
      {:else if e.server}
        <span class="plugin-settings-tag">配布済み</span>
      {/if}
      {#if e.server?.visibility === 'private'}
        <span class="plugin-settings-tag plugin-settings-tag-private">自分のみ</span>
      {/if}
    </div>
    {#if e.error}
      <p class="plugin-settings-error">{e.error}</p>
    {/if}
    {#each e.warnings as w (w)}
      <p class="plugin-settings-warning">{w}</p>
    {/each}

  </div>
{/each}

{#if devSupported}
  <form class="plugin-settings-dev" onsubmit={saveDevDir}>
    <label class="field-label" for="plugin-settings-dev-dir">開発用フォルダ</label>
    <div class="plugin-settings-dev-row">
      <TextInput id="plugin-settings-dev-dir" bind:value={devDir} placeholder="例: /home/you/disnans-plugins" autocomplete="off" spellcheck={false} />
      <Button icon={FolderSearch} onclick={browseDevDir}>参照…</Button>
      <Button type="submit" disabled={devDir.trim() === pluginHost.devDir}><FolderOpen size={15} />設定</Button>
    </div>
    <p class="muted plugin-settings-small">
      フォルダの中のサブフォルダ（manifest.json と main.js、テーマなら theme.css）を、このデバイスでのみ読み込みます。保存すると自動で読み込み直します。
    </p>
    {#if pluginHost.devError}
      <StatusLine kind="error" icon={CircleAlert}>{pluginHost.devError}</StatusLine>
    {/if}
  </form>
{/if}


<style>
  .plugin-settings-empty,
  .plugin-settings-small {
    margin: 0;
    font-size: var(--fs-sm);
  }
  .plugin-settings-item {
    padding: var(--space-5) 0;
  }
  .plugin-settings-item + .plugin-settings-item {
    border-top: 1px solid var(--border);
  }
  .plugin-settings-item.plugin-settings-item-off :global(.plugin-settings-row .setting-row-name) {
    color: var(--text-muted);
  }
  .plugin-settings-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-2) var(--space-5);
    margin-top: var(--space-2);
    font-size: var(--fs-sm);
  }
  .plugin-settings-version,
  .plugin-settings-id {
    font-family: var(--mono);
  }
  .plugin-settings-tag {
    padding: 0 var(--space-3);
    border-radius: var(--radius-sm);
    background: var(--surface-2);
  }
  .plugin-settings-tag.plugin-settings-tag-dev {
    background: var(--accent-soft);
    color: var(--accent);
  }
  .plugin-settings-tag.plugin-settings-tag-private {
    background: var(--mention-soft);
    color: var(--mention);
  }
  .plugin-settings-warning {
    margin: var(--space-3) 0 0;
    color: var(--warning);
    font-size: var(--fs-sm);
    overflow-wrap: anywhere;
  }

  .plugin-settings-error {
    margin: var(--space-3) 0 0;
    color: var(--danger);
    font-size: var(--fs-sm);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
    -webkit-user-select: text;
    user-select: text;
  }
  /* トグルと、その右の歯車（設定画面を開く） */
  .plugin-settings-controls {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .plugin-settings-dev {
    padding-top: var(--space-6);
    border-top: 1px solid var(--border);
  }
  .plugin-settings-dev > * + * {
    margin-top: var(--space-3);
  }
  .plugin-settings-dev-row {
    display: flex;
    gap: var(--space-4);
  }
  .plugin-settings-dev-row > :global(.input) {
    flex: 1;
    min-width: 0;
  }
  .plugin-settings-dev-row > :global(.btn) {
    height: 40px;
  }
</style>
