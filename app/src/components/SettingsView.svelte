<script lang="ts">
  import { onMount, tick } from 'svelte';
  import Bell from '@lucide/svelte/icons/bell';
  import Send from '@lucide/svelte/icons/send';
  import Server from '@lucide/svelte/icons/server';
  import Camera from '@lucide/svelte/icons/camera';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Check from '@lucide/svelte/icons/check';
  import X from '@lucide/svelte/icons/x';
  import ImageUp from '@lucide/svelte/icons/image-up';
  import Undo2 from '@lucide/svelte/icons/undo-2';
  import Avatar from './Avatar.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Menu from '@3pino/ui-kit-web/Menu.svelte';
  import MenuItem from '@3pino/ui-kit-web/MenuItem.svelte';
  import TextInput from '@3pino/ui-kit-web/TextInput.svelte';
  import SettingChecks from '@3pino/app-kit-web/android/SettingChecks.svelte';
  import type { SettingId } from '@3pino/app-kit-web/android';
  import UpdateSettings from '@3pino/app-kit-web/updater/UpdateSettings.svelte';
  import StatusLine from '@3pino/ui-kit-web/StatusLine.svelte';
  import PluginSettings from './PluginSettings.svelte';
  import ThemeSettings from './ThemeSettings.svelte';
  import HotkeySettings from './HotkeySettings.svelte';
  import NavBarSettings from './NavBarSettings.svelte';
  import ComposerMenuSettings from './ComposerMenuSettings.svelte';
  import CallDeviceSettings from './CallDeviceSettings.svelte';
  import ScreenShareSettings from './ScreenShareSettings.svelte';
  import { screenShareSettings } from '../lib/call/screen/settings.svelte';
  import { screenCaptureApi } from '../lib/media/nativeScreen';
  import SettingsTree from './SettingsTree.svelte';
  import PanelBar from '@3pino/ui-kit-web/PanelBar.svelte';
  import DeviceKindSettings from './DeviceKindSettings.svelte';
  import DeviceListSettings from './DeviceListSettings.svelte';
  import DiagnosticsPage from '@3pino/app-kit-web/diag/DiagnosticsPage.svelte';
  import DiagnosticsRow from '@3pino/app-kit-web/diag/DiagnosticsRow.svelte';
  import { diagContext } from '../lib/diagContext';
  import { client } from '../lib/stores/client.svelte';
  import { ui } from '../lib/stores/ui.svelte';
  import { SETTINGS_TOP, settingsPage, type UiSlot } from '../lib/uiTree';
  import type { Updater } from '@3pino/app-kit-web/updater';
  import { applyServerUrl, devUser, getServerUrl, isCustomAvatar } from '../lib/config';
  import { saveServerUrl } from '../lib/desktopStorage';
  import { notifications, type Delivery } from '../lib/stores/notifications.svelte';
  import { openPinohub } from '../lib/connection';
  import { deviceSettings } from '../lib/stores/deviceSettings.svelte';

  let { updater }: { updater: Updater } = $props();

  // 表示名は、カードの名前を押したときだけその場で編集する
  let editingName = $state(false);
  let name = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);

  // アバター
  let avatarInput = $state<HTMLInputElement>();
  let avatarMenuOpen = $state(false);
  let avatarBusy = $state(false);

  onMount(() => {
    void updater.loadVersion();
    // デバイスごとの設定は、他のデバイスの変更がイベントで届かないので、開くたびに読み直す
    void deviceSettings.refresh();
    if (notifications.backend !== 'android') return;
    // 接続の状態や、デバイスの設定画面から戻ったときの変化を反映する
    void notifications.refresh();
    const timer = setInterval(() => void notifications.refresh(), 3000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void notifications.refresh();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  });

  // ページの構造は設定の木（lib/uiTree.ts。正は core の view::ui）。Slot の中身はこのファイルの slot で描く
  const topPage = settingsPage(SETTINGS_TOP)!;
  const subPage = $derived(ui.settingsSub ? settingsPage(ui.settingsSub) : undefined);

  const perm = $derived(notifications.permission);

  // Android の通知に要る設定。足りないものは「修正」で、Shizuku を通して付ける（設定画面へは案内しない）
  const ANDROID_SETTINGS: { id: SettingId; name: string }[] = [{ id: 'notifications', name: '通知の許可' }];
  const android = $derived(notifications.android);

  // Android の通知は Pinohub が受け取る。届かないときは、状態を出す
  const DELIVERY_TEXT: Record<Delivery, string> = {
    ok: '',
    absent: '通知には Pinohub が必要',
    denied: 'Pinohub の利用不可',
    no_server: 'Pinohub のサーバーが未設定',
    other_server: 'Pinohub が別のサーバーに接続中',
    stopped: 'Pinohub 停止中',
    connecting: 'Pinohub 接続中',
  };

  const changed = $derived(name.trim() !== '' && name.trim() !== client.me?.display_name);

  async function startEditName() {
    name = client.me?.display_name ?? '';
    error = null;
    editingName = true;
    await tick();
    const input = document.getElementById('settings-display-name-input') as HTMLInputElement | null;
    input?.focus();
    input?.select();
  }

  function cancelEditName() {
    editingName = false;
    error = null;
  }

  async function save(e: SubmitEvent) {
    e.preventDefault();
    if (saving) return;
    // 変えていなければ、そのまま閉じる
    if (!changed) {
      if (name.trim() === client.me?.display_name) cancelEditName();
      return;
    }
    saving = true;
    error = null;
    try {
      await client.updateDisplayName(name.trim());
      editingName = false;
      ui.toast('表示名を変更しました');
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    } finally {
      saving = false;
    }
  }

  function onNameKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancelEditName();
    }
  }

  // 自分で設定した画像なら、選び直すか Tailscale の画像に戻すかをメニューで選ぶ。そうでなければすぐ画像を選ぶ
  function onAvatarClick() {
    if (avatarBusy) return;
    if (isCustomAvatar(client.me?.avatar_url)) avatarMenuOpen = true;
    else avatarInput?.click();
  }

  function pickAvatar() {
    avatarMenuOpen = false;
    avatarInput?.click();
  }

  async function onAvatarPicked(e: Event & { currentTarget: HTMLInputElement }) {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = '';
    if (!file) return;
    avatarBusy = true;
    try {
      await client.setAvatar(file);
      ui.toast('アバターを変更しました');
    } catch (err) {
      ui.toast(`アバターを変更できませんでした: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      avatarBusy = false;
    }
  }

  async function revertAvatar() {
    avatarMenuOpen = false;
    avatarBusy = true;
    try {
      await client.clearAvatar();
      ui.toast('Tailscale の画像に戻しました');
    } catch (err) {
      ui.toast(`アバターを戻せませんでした: ${err instanceof Error ? err.message : String(err)}`, 'error');
    } finally {
      avatarBusy = false;
    }
  }

  async function changeServer() {
    const ok = await ui.confirm({
      title: 'サーバーを変更しますか？',
      body: `現在: ${getServerUrl() || '未設定'}\nアプリを再読み込みして、接続先の設定画面に戻ります。`,
      okLabel: '変更する',
    });
    if (!ok) return;
    try {
      const result = await saveServerUrl(null);
      if (result.status === 'legacy-fallback') {
        ui.toast('共有ファイルへ保存できませんでした。接続先は変更されていません。', 'error');
        return;
      }
      if (result.status === 'superseded') {
        ui.toast(`別の接続先が保存されました: ${result.value ?? '未設定'}`, 'error');
        return;
      }
      if (result.status === 'shared') applyServerUrl(null);
      location.reload();
    } catch (err) {
      ui.toast(`接続先を保存できませんでした: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
  }
</script>

{#snippet slot(item: UiSlot)}
  {#if item.id === 'profile'}
    <div class="settings-profile-card">
      {#if client.me}
        <div class="settings-profile-avatar-wrap">
          <button
            type="button"
            id="settings-profile-avatar"
            class="settings-profile-avatar"
            class:settings-profile-avatar-busy={avatarBusy}
            aria-label="アバターを変更"
            title="アバターを変更"
            aria-busy={avatarBusy}
            onclick={onAvatarClick}
          >
            <Avatar user={client.me} id={client.me.id} size={44} />
            <span class="settings-profile-avatar-badge" aria-hidden="true"><Camera size={12} /></span>
          </button>
          {#if avatarMenuOpen}
            <Menu class="settings-avatar-menu" label="アバター" onclose={() => (avatarMenuOpen = false)}>
              <MenuItem class="settings-avatar-menu-pick" icon={ImageUp} onclick={pickAvatar}>画像を選択</MenuItem>
              <MenuItem class="settings-avatar-menu-revert" icon={Undo2} onclick={() => void revertAvatar()}>Tailscale の画像に戻す</MenuItem>
            </Menu>
          {/if}
          <input bind:this={avatarInput} id="settings-avatar-input" type="file" accept="image/*" hidden onchange={onAvatarPicked} />
        </div>
        <div class="settings-profile-text">
          {#if editingName}
            <form id="settings-display-name-form" class="settings-display-name-form" onsubmit={save}>
              <TextInput
                id="settings-display-name-input"
                class="settings-display-name-input"
                bind:value={name}
                maxlength={32}
                autocomplete="nickname"
                aria-label="表示名"
                enterkeyhint="done"
                onkeydown={onNameKeydown}
              />
              <IconButton type="submit" label="保存" class="settings-display-name-save" disabled={saving}><Check size={18} /></IconButton>
              <IconButton label="キャンセル" class="settings-display-name-cancel" onclick={cancelEditName}><X size={18} /></IconButton>
            </form>
            {#if error}<p class="settings-display-name-error">{error}</p>{/if}
          {:else}
            <button type="button" id="settings-profile-display-name" class="settings-profile-display-name" title="表示名を変更" onclick={() => void startEditName()}>
              <span class="settings-profile-display-name-text">{client.me.display_name}</span>
              <Pencil size={13} class="settings-profile-display-name-icon" />
            </button>
          {/if}
          <div class="muted settings-small-text settings-profile-login-name">{client.me.login_name}</div>
        </div>
      {/if}
      <!-- このデバイスの種類は、プロフィールのカードの右に並べる -->
      <DeviceKindSettings />
    </div>
  {:else if item.id === 'customThemes'}
    <ThemeSettings />
  {:else if item.id === 'notifications'}
    {#if notifications.backend === 'android'}
      <SettingChecks
        items={ANDROID_SETTINGS}
        notify={(text, kind) => ui.toast(text, kind)}
        onchange={() => void notifications.refresh()}
      />
      {#if android && android.delivery !== 'ok'}
        <StatusLine kind={android.delivery === 'connecting' ? 'muted' : 'warn'} busy={android.delivery === 'connecting'}>
          {DELIVERY_TEXT[android.delivery]}
        </StatusLine>
        <Button onclick={() => void openPinohub()}>Pinohub を開く</Button>
      {/if}
    {:else if perm === 'denied'}
      <p class="muted settings-small-text">通知はブロックされています。OS の設定から許可できます。</p>
    {:else if perm === 'default'}
      <Button onclick={() => notifications.requestPermission()}>
        <Bell size={15} />通知を許可する
      </Button>
    {/if}
    <Button disabled={notifications.sendingSample} onclick={() => notifications.sendSample()}>
      <Send size={15} />サンプル通知を送信
    </Button>
  {:else if item.id === 'plugins'}
    <PluginSettings />
  {:else if item.id === 'server'}
    <div class="settings-server">
      <p class="muted settings-small-text settings-server-line">
        <Server size={13} />
        <span class="settings-server-url selectable">{getServerUrl() || '未設定'}</span>
      </p>
      <Button class="settings-change-server" onclick={changeServer}>サーバーを変更</Button>
    </div>
    {#if devUser}<p class="muted settings-small-text">開発ユーザー: {devUser}</p>{/if}
  {:else if item.id === 'version'}
    <UpdateSettings {updater} appName="Disnans" notify={(text) => ui.toast(text)} />
  {:else if item.id === 'hotkeys'}
    <HotkeySettings />
  {:else if item.id === 'navBar'}
    <NavBarSettings />
  {:else if item.id === 'composerMenu'}
    <ComposerMenuSettings />
  {:else if item.id === 'callDevices'}
    <CallDeviceSettings />
    <ScreenShareSettings settings={screenShareSettings} snapshot={screenCaptureApi.snapshot} />
  {:else if item.id === 'deviceList'}
    <DeviceListSettings />
  {:else if item.id === 'diagnostics'}
    <DiagnosticsRow onclick={() => ui.openSettingsSub('diag')} />
  {/if}
{/snippet}

<div id="settings" class="settings-view">
  <!-- サブページ。一覧の上に重ねる（一覧はそのままにして、戻ったときに元の位置へ戻す） -->
  {#if ui.settingsSub}
    <div id="settings-sub-page" class="settings-sub-page" data-sub={ui.settingsSub}>
      {#if ui.settingsSub === 'diag'}
        <DiagnosticsPage context={diagContext} notify={(text, kind, action) => ui.toast(text, kind, action)} />
      {:else}
        <PanelBar class="settings-blank-bar" />
        <div class="scroll settings-sub-page-body">
          <div class="settings-sub-page-content">
            {#if subPage}<SettingsTree page={subPage} {slot} />{/if}
          </div>
        </div>
      {/if}
    </div>
  {/if}

  <header class="top-bar settings-blank-bar"></header>

  <div class="scroll settings-body" inert={!!ui.settingsSub}>
    <div class="settings-content">
      <SettingsTree page={topPage} {slot} />
    </div>
  </div>
</div>

<style>
  /* 上の枠（通話のバー・プラグインのステータス欄）に中身があるときは、その枠が安全域を取るので、空の見出しの行は出さない */
  :global(.shell-root:has(.top-slot .call-bar, .top-slot .plugin-status-item > :not(:empty))) .settings-view :global(.settings-blank-bar) {
    display: none;
  }
  /* 設定画面は文章ではないので、文字を選択できないようにする（入力欄は除く） */
  .settings-view {
    -webkit-user-select: none;
    user-select: none;
    position: relative;
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    min-height: 0;
  }
  .settings-body {
    flex: 1;
    min-height: 0;
  }
  /* 「操作」のサブページ。一覧の上を覆う。左上に戻るボタン、中は設定と同じ幅で並べる */
  .settings-sub-page {
    position: absolute;
    inset: 0;
    z-index: 1;
    display: flex;
    flex-direction: column;
    min-height: 0;
    background: var(--bg);
  }
  .settings-sub-page-body {
    flex: 1;
    min-height: 0;
  }
  .settings-sub-page-content {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--space-4) var(--space-7) 32px;
    display: flex;
    flex-direction: column;
    gap: var(--space-7);
  }
  .settings-content {
    max-width: 640px;
    margin: 0 auto;
    padding: var(--space-4) var(--space-7) 32px;
  }
  .settings-profile-card {
    display: flex;
    align-items: center;
    gap: var(--space-6);
    margin-bottom: var(--space-7);
  }
  .settings-profile-text {
    flex: 1;
    min-width: 0;
  }
  /* アバターを押すと画像を選ぶ。右下にカメラの印を付ける */
  .settings-profile-avatar-wrap {
    position: relative;
    flex: none;
  }
  .settings-profile-avatar {
    position: relative;
    display: block;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    cursor: pointer;
  }
  .settings-profile-avatar.settings-profile-avatar-busy {
    opacity: 0.5;
    pointer-events: none;
  }
  .settings-profile-avatar-badge {
    position: absolute;
    right: -2px;
    bottom: -2px;
    display: grid;
    place-items: center;
    width: 20px;
    height: 20px;
    border-radius: 50%;
    background: var(--surface-2);
    border: 2px solid var(--bg);
    color: var(--text-muted);
  }
  .settings-profile-avatar-wrap > :global(.settings-avatar-menu) {
    position: absolute;
    top: calc(100% + 6px);
    left: 0;
  }
  /* 名前を押すと、その場で表示名を編集する */
  .settings-profile-display-name {
    display: inline-flex;
    align-items: center;
    gap: var(--space-3);
    max-width: 100%;
    padding: 0;
    border: none;
    background: transparent;
    color: var(--text);
    font-weight: var(--fw-bold);
    font-size: var(--fs-lg);
    text-align: left;
    cursor: pointer;
  }
  .settings-profile-display-name-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .settings-profile-display-name > :global(.settings-profile-display-name-icon) {
    flex: none;
    color: var(--text-muted);
  }
  .settings-display-name-form {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }
  .settings-display-name-form > :global(.settings-display-name-input) {
    flex: 1;
    min-width: 0;
  }
  .settings-small-text {
    font-size: var(--fs-sm);
    margin: 0;
  }
  /* サーバーの表示と「サーバーを変更」を横に並べる。狭いときは折り返す */
  .settings-server {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3) var(--space-6);
  }
  .settings-server-line {
    flex: 1 1 12em;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: var(--space-3);
  }
  .settings-server-url {
    overflow-wrap: anywhere;
  }
  .settings-display-name-error {
    color: var(--danger);
    font-size: var(--fs-sm);
    margin: var(--space-3) 0 0;
  }
</style>
