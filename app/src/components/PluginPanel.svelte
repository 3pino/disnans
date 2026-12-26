<script lang="ts">
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import X from '@lucide/svelte/icons/x';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Icon from '@3pino/ui-kit-web/Icon.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import { pluginHost } from '../lib/plugins/host.svelte';
  import type { ViewHandle, ViewHeader } from '../lib/plugins/runtime';
  import { errorForLog } from '../lib/logSafe';

  // プラグインの view を出すパネル（枠は返信のツリーと同じ）。view は containerEl に自分で描く。
  // 上部の題名・アイコンは view が決める（View.title / View.icon、setTitle / setIcon）。省くとプラグイン名・プラグインのアイコン、空文字列なら出さない
  // bare: 題名・戻る・閉じるの行を出さない（view が上端の行を自分で持つ画面。上端の安全域も view 側が取る）
  let { plugin, view, sessionId, bare = false }: { plugin: string; view: string; sessionId: string | null; bare?: boolean } = $props();

  const runtime = $derived(pluginHost.runtime(plugin));
  let containerEl: HTMLDivElement | undefined = $state();
  let header = $state<ViewHeader>({ title: null, icon: null });
  let error = $state<string | null>(null);
  let opening = $state(true);

  const title = $derived(header.title ?? runtime?.manifest.name ?? plugin);
  const icon = $derived(header.icon ?? pluginHost.pluginIcon(plugin));

  $effect(() => {
    const r = runtime;
    const el = containerEl;
    const v = view;
    const sid = sessionId;
    if (!el) return;
    if (!r) {
      opening = false;
      error = 'プラグインが読み込まれていないため、開けません。';
      return;
    }
    let handle: ViewHandle | null = null;
    let cancelled = false;
    opening = true;
    error = null;
    header = { title: null, icon: null };
    el.replaceChildren();
    r.mountView(v, sid, el, (h) => {
      if (!cancelled) header = h;
    }).then(
      (h) => {
        if (cancelled) {
          h.close();
          return;
        }
        handle = h;
        opening = false;
      },
      (e: unknown) => {
        if (cancelled) return;
        console.error(`[plugin:${r.id}] could not open the view`, errorForLog(e));
        error = `開けませんでした: ${e instanceof Error ? e.message : String(e)}`;
        opening = false;
      },
    );
    return () => {
      cancelled = true;
      handle?.close();
      el.replaceChildren();
    };
  });
</script>

<div id="plugin-panel" class="plugin-panel" data-plugin={plugin}>
  {#if !bare}
  <header class="plugin-panel-header">
    {#if ui.isMobile}
      <!-- モバイルは戻るボタンと題名 -->
      <IconButton class="plugin-panel-back" label="戻る" onclick={() => ui.back()}><ArrowLeft size={20} /></IconButton>
      <div class="plugin-panel-title">{#if title}<span class="plugin-panel-title-text">{title}</span>{/if}</div>
    {:else}
      <div class="plugin-panel-title">
        {#if icon}<Icon {icon} size={16} />{/if}
        {#if title}<span class="plugin-panel-title-text">{title}</span>{/if}
      </div>
      <IconButton class="plugin-panel-close" label="閉じる" onclick={() => ui.closePanel()}><X size={18} /></IconButton>
    {/if}
  </header>
  {/if}

  {#if error}
    <div class="plugin-panel-status muted">{error}</div>
  {:else if opening}
    <div class="plugin-panel-status"><Loader center /></div>
  {/if}
  <div class="scroll plugin-panel-body" bind:this={containerEl}></div>
</div>

<style>
  .plugin-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    background: var(--bg);
  }
  .plugin-panel-header {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    height: 52px;
    padding: 0 var(--space-4) 0 var(--space-7);
    border-bottom: 1px solid var(--border);
    flex: none;
  }
  .plugin-panel-title {
    flex: 1;
    display: flex;
    align-items: center;
    gap: var(--space-4);
    min-width: 0;
    font-weight: var(--fw-semibold);
  }
  .plugin-panel-title-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .plugin-panel-body {
    flex: 1;
    min-height: 0;
  }
  .plugin-panel-status {
    padding: 32px var(--space-7);
    text-align: center;
  }
  :global(:where(html.is-mobile)) .plugin-panel-header {
    padding: var(--space-2) var(--space-4) var(--space-2) var(--space-2);
    height: auto;
    border-bottom: none;
  }
  :global(:where(html.is-mobile)) .plugin-panel-header > :global(.plugin-panel-back) {
    width: 40px;
    height: 40px;
  }
</style>
