<script lang="ts">
  import LoaderCircle from '@lucide/svelte/icons/loader-circle';
  import AppIcon from './AppIcon.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import TextInput from '@3pino/ui-kit-web/TextInput.svelte';
  import { api } from '../lib/api';
  import { applyServerUrl, normalizeServerUrl } from '../lib/config';
  import { saveServerUrl } from '../lib/desktopStorage';

  let { ondone }: { ondone: () => void } = $props();

  let url = $state('');
  let checking = $state(false);
  let error = $state<string | null>(null);
  let failedOnce = $state(false);

  async function persistServer(u: string): Promise<void> {
    const result = await saveServerUrl(u);
    if (result.status === 'shared') {
      applyServerUrl(u);
      return;
    }
    if (result.status === 'local') return;
    throw new Error(result.status === 'legacy-fallback'
      ? '共有ファイルへ保存できませんでした。接続先は共有されていません。'
      : `別の接続先が保存されました: ${result.value ?? '未設定'}`);
  }

  async function submit(e: SubmitEvent) {
    e.preventDefault();
    const u = normalizeServerUrl(url);
    if (!u) return;
    checking = true;
    error = null;
    try {
      const me = await api.probe(u);
      await persistServer(u);
      void me;
      ondone();
    } catch (err) {
      failedOnce = true;
      error = err instanceof Error ? err.message : String(err);
    } finally {
      checking = false;
    }
  }

  async function saveAnyway() {
    const u = normalizeServerUrl(url);
    if (!u || checking) return;
    checking = true;
    error = null;
    try {
      await persistServer(u);
      ondone();
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      checking = false;
    }
  }
</script>

<div id="setup" class="setup">
  <form class="setup-card" onsubmit={submit}>
    <div class="setup-logo"><AppIcon size={40} /></div>
    <h1 class="setup-title">Disnans へようこそ</h1>
    <p class="muted setup-intro">
      接続するサーバーのアドレスを入力してください。Tailscale の IP アドレスか MagicDNS の名前が使用できます。
    </p>
    <label class="field-label setup-server-label" for="setup-server-url">サーバー</label>
    <TextInput
      id="setup-server-url"
      class="setup-server-input"
      bind:value={url}
      placeholder="http://homeserver:8100/disnans"
      autocapitalize="off"
      autocorrect="off"
      spellcheck="false"
      inputmode="url"
      required
    />
    {#if error}
      <p class="setup-error selectable">接続できませんでした: {error}<br />Tailscale に接続しているか確認してください。</p>
    {/if}
    <Button type="submit" variant="primary" class="setup-connect" disabled={checking || !url.trim()}>
      {#if checking}<LoaderCircle size={16} class="spin" />{/if}
      接続する
    </Button>
    {#if failedOnce}
      <Button class="setup-save-anyway" onclick={saveAnyway}>確認せずに保存</Button>
    {/if}
  </form>
</div>

<style>
  .setup {
    display: grid;
    place-items: center;
    min-height: 100%;
    padding: calc(env(safe-area-inset-top) + var(--space-8)) var(--space-7) calc(env(safe-area-inset-bottom) + var(--space-8));
  }
  .setup-card {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
    width: min(400px, 100%);
    padding: 28px var(--space-8);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow);
  }
  .setup-logo {
    color: var(--accent);
  }
  .setup-title {
    margin: var(--space-2) 0 0;
    font-size: var(--fs-xl);
  }
  .setup-intro,
  .setup-error {
    margin: 0 0 var(--space-3);
    font-size: var(--fs-base);
  }
  /* フォームの縦の間隔は gap で取るので、見出しの下の余白はなくす */
  .setup-server-label {
    margin-bottom: 0;
  }
  .setup-error {
    color: var(--danger);
    font-size: var(--fs-sm);
  }
  .setup-card > :global(.btn) {
    height: 42px;
    margin-top: var(--space-3);
  }
  .setup-card > :global(.setup-save-anyway) {
    background: transparent;
    margin-top: 0;
  }
</style>
