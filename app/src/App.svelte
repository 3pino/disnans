<script lang="ts">
  import { onMount } from 'svelte';
  import Shell from './components/Shell.svelte';
  import ServerState from './components/ServerState.svelte';
  import ConfirmDialog from './components/ConfirmDialog.svelte';
  import Toasts from './components/Toasts.svelte';
  import Lightbox from './components/Lightbox.svelte';
  import { applyServerUrl } from './lib/config';
  import { flushDraftSaves } from './lib/drafts';
  import { NOTICE_MS, ServerMove } from './lib/serverMove';
  import { isTauri } from './lib/platform';
  import { pinohubServer } from './lib/stores/pinohubServer.svelte';
  import { outage } from './lib/stores/outage.svelte';
  import { outageDeps } from './lib/connectionCheck';
  import { client } from './lib/stores/client.svelte';
  import { ui } from './lib/stores/ui.svelte';
  import { orientation } from './lib/stores/orientation.svelte';
  import { presence } from './lib/stores/presence.svelte';
  import { deviceSettings } from './lib/stores/deviceSettings.svelte';
  import { prefs } from './lib/stores/prefs.svelte';
  import { onForeground } from '@3pino/app-kit-web/core/foreground';
  import { notifications } from './lib/stores/notifications.svelte';
  import { startShareReceiver } from './lib/share';
  import { pluginHost } from './lib/plugins/host.svelte';
  import { startDropGuard } from '@3pino/app-kit-web/core/dropGuard';
  import { startAppShell } from '@3pino/app-kit-web/shell';
  import { updater } from './lib/stores/updater.svelte';
  import { startHapticsPreferences } from './lib/haptics';
  import { startDevCliBridge } from './lib/devCliBridge';
  import { commandErrorForLog } from './lib/logSafe';
  import { holdForReload, startUpdateRestart } from './lib/updateRestart/register.svelte';

  ui.init();
  // At startup, not in a screen: what is restored waits in the stores until the screens are there
  startUpdateRestart();

  // Tauri では、サーバーのアドレスを Pinohub から受け取るまで、接続を始めない
  const addressed = $derived(!isTauri() || pinohubServer.url !== '');

  $effect(() => {
    if (!addressed) return;
    client.start();
    pluginHost.start();
    orientation.start();
    presence.start();
    void deviceSettings.start();
    void notifications.init();
    void startShareReceiver();
  });

  // WebView 自身の長押しの振動も含め、操作時の振動の設定をネイティブへ同期する。
  onMount(() => startHapticsPreferences());

  // The WebView side of `disnans dev` (desktop only)
  onMount(() => {
    let stop: (() => void) | undefined;
    let disposed = false;
    void startDevCliBridge()
      .then((cleanup) => {
        if (disposed) cleanup();
        else stop = cleanup;
      })
      .catch((error) => console.warn('failed to start the developer CLI bridge', commandErrorForLog(error)));
    return () => {
      disposed = true;
      stop?.();
    };
  });

  // ウィンドウに戻ったら、他の手段（CLI など）で変わった設定を読み直す（間引きは各 store の中）
  onMount(() => onForeground(() => {
    void deviceSettings.refresh({ quiet: true });
    void prefs.refresh();
  }));

  // Pinohub のサーバーが変わったら、下書きなどを保存して読み込み直す
  const serverMove = new ServerMove({
    latest: () => pinohubServer.latest,
    keep: async () => {
      await flushDraftSaves();
      return holdForReload();
    },
    restart: (url, commit) => {
      // 読み込み直す前に伝える（通話から抜ける。プラグインの session.onServerChange）
      applyServerUrl(url);
      commit();
      location.reload();
    },
    notify: (text, retry) => ui.toast(text, 'error', { label: '再試行', run: retry }, NOTICE_MS),
    dismiss: (id) => ui.dismiss(id),
  });

  // 接続が切れている間の表示（画面の中央・通知・入力欄のアイコン・設定の「接続」）
  onMount(() => (isTauri() ? outage.start(outageDeps()) : undefined));

  // 接続できない間に読めなかったデバイスの設定は、つながったら読み直す
  onMount(() => deviceSettings.follow({ up: () => client.status === 'open', subscribe: (fn) => client.subscribeLink(fn) }));

  onMount(() => {
    const stop = pinohubServer.start({
      moved: (url) => serverMove.to(url),
      reached: () => {
        if (client.status !== 'open') client.reconnect();
      },
    });
    const unsubscribe = client.subscribeLink((up) => {
      if (!up) pinohubServer.refresh();
    });
    return () => {
      unsubscribe();
      stop();
    };
  });

  // 画面の枠の起動（app-kit-web の startAppShell）: 見えている高さへの追従と拡大の禁止、WebView の右クリックのメニューを出さない、
  // アップデートの確認、外部リンクは既定のブラウザ、Ctrl+Shift+I で開発者ツール（デスクトップのみ）、PC の Alt+← で戻る、
  // 戻る操作（Android の戻るボタン）で遷移の履歴を1つずつ戻る（画像の全画面 → プラグインの層 → 来た画面。lib/navHistory.ts）。
  // チャットのトップで何も開いていなければ、履歴が尽きてアプリが裏に回る。履歴に沿うのはモバイルの表示か Android のときだけ
  startAppShell({
    nav: { depth: () => ui.backDepth(), back: () => ui.back() },
    backLayer: (close) => ui.addPluginBack(close),
    depthKey: 'disnansDepth',
    backNav: 'mobile',
    isMobile: () => ui.isMobile,
    backKey: 'always',
    devtoolsF12: false,
    update: {
      updater,
      keyPrefix: 'disnans',
      notify: (version) =>
        ui.toast(`新しいバージョン v${version} があります`, 'info', {
          label: '設定を開く',
          run: () => {
            ui.openSettings();
            // To the アプリについて section of the settings (scrolls after the render)
            setTimeout(() => document.querySelector('.settings-app')?.scrollIntoView({ block: 'start' }), 0);
          },
        }),
    },
  });

  // ファイルをどこに落としても、WebView がファイルへ移動しない（受け取りは ChatView が行う）
  onMount(() => startDropGuard());

  // 設定のタブを離れたら、プラグインの設定画面と設定のサブページは閉じる
  $effect(() => {
    if (ui.tab === 'settings') return;
    if (ui.pluginSettings) ui.closePluginSettings();
    if (ui.settingsSub) ui.closeSettingsSub();
  });
</script>

{#if addressed}
  <Shell {updater} />
  <ConfirmDialog />
  <Lightbox />
{:else}
  <div class="app-server-state"><ServerState /></div>
{/if}
<Toasts />

<style>
  .app-server-state {
    height: 100%;
    display: flex;
    flex-direction: column;
  }
</style>
