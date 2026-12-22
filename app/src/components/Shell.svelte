<script lang="ts">
  import { onMount } from 'svelte';
  import ChatView from './ChatView.svelte';
  import PluginPanel from './PluginPanel.svelte';
  import TimelinePanel from './TimelinePanel.svelte';
  import SettingsView from './SettingsView.svelte';
  import CallView from './CallView.svelte';
  import PluginSettingsPage from './PluginSettingsPage.svelte';
  import ConnectionBanner from './ConnectionBanner.svelte';
  import NavBar from './NavBar.svelte';
  import TopBarSlot from './TopBarSlot.svelte';
  import CommandPalette from './CommandPalette.svelte';
  import ScreenShareOverlay from './ScreenShareOverlay.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import { devCli } from '../lib/stores/devCli.svelte';
  import { commandHost } from '../lib/commandHost.svelte';
  import { commandList } from '../lib/commands.svelte';
  import { navActiveId, visibleNavItems } from '../lib/navBar';
  import { viewCommandOf } from '../lib/plugins/navItemCommand';
  import { navBar } from '../lib/stores/navBar.svelte';
  import { isFullPanel } from '../lib/navHistory';
  import { watchSubSlide, watchTabSlide } from '@3pino/ui-kit-web/slide.svelte';
  import type { Updater } from '@3pino/app-kit-web/updater';

  let { updater }: { updater: Updater } = $props();

  const panelOpen = $derived(ui.panel !== null);

  function openDevCliSettings() {
    ui.openSettings();
    // Scroll after the settings are drawn
    setTimeout(() => document.querySelector('.settings-app')?.scrollIntoView({ block: 'start' }), 0);
  }
  // チャットは Chat タブのときだけ。設定・通話はその場所を使う（どの幅でも同じ）
  const showChat = $derived(ui.tab === 'chat');

  // 設定（ホットキーなど）の読み込み・本体のコマンドの登録・ホットキーの受け付けを始める
  onMount(() => commandHost.start());
  // 全画面の plugin view（registerView の layout: 'full'）は、通話・設定と同じく、チャットや他の画面の代わりに主の場所をぜんぶ使う（どの幅でも）。
  // 狭い画面では、ナビゲーションバーの上に収めてナビバーを出し続ける（重ならない）。
  // チャット・設定・通話は外さず、高さを 0 にして（広い画面では隠して）マウントしたままにする
  const fullView = $derived(isFullPanel(ui.panel));
  // モバイルではパネルがチャットを覆う（全画面の view のときは、チャットは開いていても出さない）
  const chatVisible = $derived(showChat && !(ui.isMobile && panelOpen) && !fullView);

  let shellEl = $state<HTMLElement>();
  let settingsShellEl = $state<HTMLElement>();
  const navIds = $derived(visibleNavItems(navBar.items, new Set(commandList().map((c) => c.id))));
  const activeNav = $derived(
    navActiveId({ tab: ui.tab, viewCommand: ui.panel?.kind === 'plugin' ? viewCommandOf(ui.panel.view) : null }) ?? ui.tab,
  );
  const settingsSubKey = $derived(
    ui.pluginSettings ? `plugin:${ui.pluginSettings}` : ui.settingsSub ? `sub:${ui.settingsSub}` : null,
  );

  function settingsSlideTarget(root: HTMLElement | undefined): HTMLElement | null {
    if (!root) return null;
    return (
      root.querySelector<HTMLElement>('.plugin-settings-page-content') ??
      root.querySelector<HTMLElement>('#settings-sub-page .settings-sub-page-content') ??
      root.querySelector<HTMLElement>('.settings-content')
    );
  }

  function shellSlideTargets(host: HTMLElement | undefined): HTMLElement[] {
    if (!host) return [];
    const full = host.querySelector<HTMLElement>(':scope > .shell-panel-full');
    if (full) return [full];
    const settingsPane = host.querySelector<HTMLElement>(':scope > .shell-settings:not(.shell-away)');
    if (settingsPane) {
      const t = settingsSlideTarget(settingsPane);
      return t ? [t] : [settingsPane];
    }
    const callPane = host.querySelector<HTMLElement>(':scope > .shell-call:not(.shell-away)');
    if (callPane) {
      const root = callPane.firstElementChild;
      if (root instanceof HTMLElement) {
        const parts = [...root.children].filter(
          (el): el is HTMLElement => el instanceof HTMLElement && !el.classList.contains('top-bar') && !el.hasAttribute('data-slide-overlay'),
        );
        if (parts.length > 0) return parts;
      }
      return [callPane];
    }
    const chatPane = host.querySelector<HTMLElement>(':scope > #main-chat:not(.shell-main-chat-hidden):not(.shell-away)');
    if (chatPane) {
      const parts = [...chatPane.children].filter(
        (el): el is HTMLElement => el instanceof HTMLElement && !el.classList.contains('top-bar') && !el.hasAttribute('data-slide-overlay'),
      );
      return parts.length > 0 ? parts : [chatPane];
    }
    return [];
  }

  watchTabSlide({
    host: () => shellEl,
    tab: () => activeNav,
    order: () => navIds,
    vertical: () => !ui.isMobile,
    targets: () => shellSlideTargets(shellEl),
  });

  watchSubSlide(
    () => settingsSubKey,
    (k) => (k ? 1 : 0),
    {
      host: () => settingsShellEl,
      targets: () => settingsSlideTarget(settingsShellEl),
    },
  );
</script>

{#snippet mainEmpty()}
  <div class="shell-welcome">
    <p class="shell-welcome-title">ようこそ 👋</p>
    <p class="muted shell-welcome-text">最初のメッセージを送ってみましょう。</p>
  </div>
{/snippet}

<div class="shell-root">
<!-- 画面上部の共通の枠（通話のバー・プラグインのステータス欄）。どのタブでも一番上に出る -->
<TopBarSlot />
<div class="shell" bind:this={shellEl} class:shell-mobile={ui.isMobile} class:shell-with-panel={panelOpen && !fullView} data-tab={ui.tab}>
  <main id="main-chat" class="shell-main-chat" class:shell-main-chat-hidden={!showChat} class:shell-away={fullView}>
    <header class="top-bar"></header>
    <ConnectionBanner />
    <ChatView placeholder="メッセージを送信" empty={mainEmpty} active={chatVisible} />
  </main>

  {#if ui.tab === 'settings'}
    <div class="shell-settings" bind:this={settingsShellEl} class:shell-away={fullView}>
      <!-- プラグインの設定画面は一覧の代わりに出す。一覧は隠すだけにして、戻ったときに元の位置へ戻せるようにする -->
      {#if ui.pluginSettings}
        <PluginSettingsPage id={ui.pluginSettings} />
      {/if}
      <div class="shell-settings-list" hidden={!!ui.pluginSettings}><SettingsView {updater} /></div>
    </div>
  {/if}

  {#if ui.tab === 'call'}
    <div class="shell-call" class:shell-away={fullView}><CallView /></div>
  {/if}

  {#if ui.panel?.kind === 'timeline'}
    <!-- メッセージの集合（プラグインのタイムライン）。枠は同じ -->
    <div class="shell-panel">
      {#key ui.panel.id}
        <TimelinePanel id={ui.panel.id} />
      {/key}
    </div>
  {:else if ui.panel?.kind === 'replyTree'}
    <!-- 返信のツリー。表示はメッセージの集合と同じ -->
    <div class="shell-panel">
      {#key ui.panel.messageId}
        <TimelinePanel tree={{ messageId: ui.panel.messageId }} />
      {/key}
    </div>
  {:else if ui.panel?.kind === 'plugin'}
    {#if fullView}
      <!-- 全画面の view（layout: 'full'）。ヘッダーなし（上端の安全域は、この枠が取る） -->
      <div class="shell-panel shell-panel-full">
        <PluginPanel plugin={ui.panel.plugin} view={ui.panel.view} sessionId={ui.panel.sessionId} bare />
      </div>
    {:else}
      <!-- プラグインの view。枠は同じ -->
      <div class="shell-panel">
        <PluginPanel plugin={ui.panel.plugin} view={ui.panel.view} sessionId={ui.panel.sessionId} />
      </div>
    {/if}
  {/if}

  <!-- 狭い画面ではパネルが開いている間は出さない（下の横並びが覆われるため）。広い画面では左に縦に出し続ける -->
  {#if !ui.isMobile || !panelOpen || fullView}
    <NavBar {updater} />
    {#if devCli.enabled}
      <!-- Shown with the navigation bar, in its corner, never over the chat -->
      <button type="button" class="shell-dev-badge" data-dev-cli-indicator title="開発者 CLI が有効です" onclick={openDevCliSettings}>DEV</button>
    {/if}
  {/if}
</div>
</div>

{#if commandHost.paletteOpen}
  <CommandPalette onclose={() => (commandHost.paletteOpen = false)} />
{/if}
<!-- コマンドパレットやタブに関係なく、一つだけマウントする -->
<ScreenShareOverlay />

<style>
  .shell-dev-badge {
    position: absolute;
    left: 2px;
    bottom: calc(2px + env(safe-area-inset-bottom, 0px));
    z-index: 2;
    padding: 0 3px;
    border: 1px solid var(--border);
    border-radius: var(--radius-pill);
    background: var(--surface-2);
    color: var(--text-muted);
    font-size: 8px;
    line-height: 1.5;
    cursor: pointer;
  }
  .shell-root {
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  /* 上の枠に中身があるときは、その下の各画面のヘッダーはステータスバー分の余白を取らない（枠が取っている） */
  .shell-root:has(:global(.call-bar, .plugin-status-item > :not(:empty))) :global(.top-bar) {
    padding-top: var(--space-2);
  }
  /* 画面の枠（.shell・.shell-mobile・広い画面でナビを左の列へ）は design-system の共通の形。ここでは上の枠の下に置く分だけ */
  .shell {
    flex: 1;
    min-height: 0;
    height: auto;
  }
  .shell.shell-with-panel:not(.shell-mobile) {
    grid-template-columns: var(--nav-side-w) minmax(320px, 1fr) minmax(320px, var(--panel-w));
  }
  .shell-settings {
    min-width: 0;
    min-height: 0;
  }
  .shell-call {
    min-width: 0;
    min-height: 0;
  }
  .shell-settings-list {
    height: 100%;
  }
  .shell-main-chat {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }
  .shell-panel {
    min-width: 0;
    min-height: 0;
    border-left: 1px solid var(--border);
  }
  .shell-welcome {
    margin: auto;
    padding: 40px var(--space-7);
    text-align: center;
  }
  .shell-welcome p {
    margin: var(--space-2);
  }
  .shell-welcome-title {
    font-size: var(--fs-xl);
    font-weight: var(--fw-bold);
  }

  /* モバイル */
  .shell-mobile .shell-main-chat,
  .shell-mobile .shell-settings,
  .shell-mobile .shell-call {
    flex: 1;
    min-height: 0;
  }
  .shell-main-chat.shell-main-chat-hidden {
    display: none;
  }
  /* ファイルエクスプローラーを出すとき、チャット・通話・設定は高さを取らない（表示は残し、戻ったときの位置を保つ） */
  .shell-mobile .shell-away {
    flex: 0 0 0;
    height: 0;
    overflow: hidden;
  }
  /* 広い画面では、隠すだけ（マウントは残す。通話は隠れていても動く） */
  .shell:not(.shell-mobile) .shell-away {
    display: none;
  }
  /* 全画面の view は、残りの場所（ナビバーの上、または広い画面の右側ぜんぶ）を使う。
     上の安全域（ステータスバー・ノッチ）は、ここ（本体）が 1 回だけ空ける。view の中の .top-bar（見出しの行）は、安全域を足さない（view は安全域を知らなくてよい）。
     上の枠（通話のバーなど）が出ているときは、その枠が安全域を取っているので、ここでは空けない */
  .shell .shell-panel.shell-panel-full {
    position: relative;
    inset: auto;
    z-index: auto;
    flex: 1;
    min-height: 0;
    animation: none;
  }
  .shell .shell-panel.shell-panel-full {
    padding-top: env(safe-area-inset-top);
    box-sizing: border-box;
  }
  .shell-root:has(:global(.call-bar, .plugin-status-item > :not(:empty))) .shell .shell-panel.shell-panel-full {
    padding-top: 0;
  }
  .shell .shell-panel.shell-panel-full :global(.top-bar) {
    padding-top: var(--space-2);
  }
  .shell-mobile .shell-panel {
    position: fixed;
    inset: 0;
    z-index: 30;
    border: none;
    /* 全画面のパネルは、ステータスバー・ノッチの分を、ここでまとめて空ける（中のヘッダーでは足さない） */
    padding-top: env(safe-area-inset-top);
    box-sizing: border-box;
    animation: slide 0.18s ease-out;
  }
  @keyframes slide {
    from {
      transform: translateX(30%);
      opacity: 0;
    }
  }
</style>
