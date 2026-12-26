<script lang="ts">
  import { onMount } from 'svelte';
  import Setup from './components/Setup.svelte';
  import Shell from './components/Shell.svelte';
  import ConfirmDialog from './components/ConfirmDialog.svelte';
  import Toasts from './components/Toasts.svelte';
  import Lightbox from './components/Lightbox.svelte';
  import { applyServerUrl, needsServerSetup, getServerUrl } from './lib/config';
  import { moveLegacyServer, movedServerUrl } from './lib/serverMove';
  import { didInitializeWithLegacyFallback, getDesktopSharedStorage, initializeDesktopStorage, isDesktopStorageSupported } from './lib/desktopStorage';
  import { flushDraftSaves } from './lib/drafts';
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
  import { watchSettingsFile } from './lib/settingsFile';
  import { commandErrorForLog } from './lib/logSafe';
  import { startUpdateRestart } from './lib/updateRestart/register.svelte';

  const desktopStorageEnabled = isDesktopStorageSupported();
  // 前の形の接続先（:8080）なら、移転先への書き換えを待ってから始める（serverMove.ts）
  let bootReady = $state(!desktopStorageEnabled && !movedServerUrl(getServerUrl()));
  let setup = $state(desktopStorageEnabled || needsServerSetup());

  ui.init();
  // At startup, not in a screen: what is restored waits in the stores until the screens are there
  startUpdateRestart();

  $effect(() => {
    if (!bootReady || setup) return;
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

  onMount(() => {
    const storageReady = desktopStorageEnabled ? initializeDesktopStorage().then((serverUrl) => {
      applyServerUrl(serverUrl);
      if (didInitializeWithLegacyFallback()) {
        ui.toast('共有ストレージを読み込めません。デバイス内の設定で起動しました。接続先や下書きの変更は他のクライアントへ共有されません。', 'error', undefined, 12_000);
      }
    }).catch((error) => {
      console.error('could not initialize the shared storage', commandErrorForLog(error));
      ui.toast('共有ストレージを初期化できません。デバイス内の設定で起動しました。接続先や下書きの変更は他のクライアントへ共有されません。', 'error', undefined, 12_000);
      // IPC未統合/障害時は既存localStorage設定で起動する（保存結果は各hostで通知）。
      applyServerUrl(getServerUrl());
    }) : Promise.resolve();
    void storageReady.then(() => moveLegacyServer()).finally(() => {
      setup = needsServerSetup();
      bootReady = true;
    });
  });

  // 別のdesktop clientが接続先を変えた場合、確認なしに通信先を切り替えない。
  onMount(() => {
    if (!desktopStorageEnabled) return;
    let promptedServer: string | undefined;
    const refreshSharedServer = async () => {
      if (!bootReady) return;
      const shared = getDesktopSharedStorage();
      if (!shared) return;
      let next: string | null;
      try {
        next = await shared.getServer();
      } catch {
        return;
      }
      const activeServer = getServerUrl() || null;
      if (next === activeServer) {
        promptedServer = undefined;
        return;
      }
      // 接続の画面では失うものが無いので、そのまま接続する
      if (setup && next) {
        applyServerUrl(next);
        setup = false;
        return;
      }
      const promptKey = next ?? '';
      if (promptKey === promptedServer) return;
      promptedServer = promptKey;
      window.setTimeout(() => {
        if (promptedServer === promptKey) promptedServer = undefined;
      }, 60_000);
      const destination = next ? `「${next}」` : '未設定';
      ui.toast(
        `別のクライアントで接続先が${destination}に変更されました。入力中の文章は保存後に再読み込みしてください。`,
        'info',
        {
          label: '保存して再読み込み',
          run: () => {
            void (async () => {
              try {
                await flushDraftSaves();
                location.reload();
              } catch (error) {
                promptedServer = undefined;
                ui.toast(`入力中の文章や添付を保護できないため再読み込みしませんでした: ${error instanceof Error ? error.message : String(error)}`, 'error');
              }
            })();
          },
        },
        60_000,
      );
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshSharedServer();
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    // PC: settings.jsonc の手編集は、前面に戻るのを待たずに反映する
    let stopSettingsWatch: (() => void) | undefined;
    let disposed = false;
    void watchSettingsFile({
      changed: () => void refreshSharedServer(),
      broken: (reason) => ui.toast(`settings.jsonc を読み込めませんでした: ${reason}`, 'error', undefined, 12_000),
    })
      .then((stop) => {
        if (disposed) stop();
        else stopSettingsWatch = stop;
      })
      .catch((error) => console.warn('could not watch settings.jsonc', commandErrorForLog(error)));
    return () => {
      disposed = true;
      stopSettingsWatch?.();
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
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

{#if !bootReady}
  <!-- Shared desktop server settings must resolve before Setup or client startup. -->
{:else if setup}
  <Setup ondone={() => (setup = false)} />
{:else}
  <Shell {updater} />
  <ConfirmDialog />
  <Lightbox />
{/if}
<Toasts />
