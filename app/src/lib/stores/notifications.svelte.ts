import { api } from '../api';
import { getServerUrl } from '../config';
import { capabilities } from '../platform';
import { invokeNative } from '@3pino/app-kit-web/core/nativeInvoke';
import { listenSystemOpen, sendSystemNote } from '../systemNotify';
import { ui, type ToastAvatar } from './ui.svelte';
import { commandErrorForLog, numbered } from '../logSafe';

/**
 * 通知の出し方は環境ごとに違う。
 * - android: Pinohub がサーバーから受け取って自前の notifier プラグインに渡し、アプリが裏にあるときに出す
 * - desktop: Rust（desktop_notify）が出す。ウィンドウにフォーカスがないときに出す
 *
 * どの環境でも、アプリを見ているときは、見ている場所以外の通知をアプリ内のトーストで出す。
 * 送ることと押したときの動作（チャットを表示する）は lib/systemNotify.ts にまとめている。
 */
export type Backend = 'android' | 'desktop';

export type Permission = NotificationPermission | 'unsupported';

/** 通知が届くかどうか（Kotlin の Delivery の code） */
export type Delivery = 'ok' | 'absent' | 'denied' | 'no_server' | 'other_server' | 'stopped' | 'connecting';

/** Android の通知の状態（notifier プラグインの status） */
export type AndroidStatus = {
  delivery: Delivery;
  permission: boolean;
};

export type NotifyEvent = {
  title: string;
  body: string;
  sample: boolean;
  /** 通知のもとのメッセージを送った人（分かるとき）。アプリ内のトーストでは、タイトルの代わりにこのアイコンを出す */
  from?: ToastAvatar | null;
};

/** 通知の出し方（方針の値。Rust の値が無いときは、Tauri かどうかと Android かどうかから推測する） */
function detectBackend(): Backend {
  return capabilities().notifyBackend;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

class Notifications {
  readonly backend: Backend = detectBackend();
  /** システム通知の許可（desktop） */
  permission = $state<Permission>('default');
  /** Android の通知の状態 */
  android = $state<AndroidStatus | null>(null);
  sendingSample = $state(false);

  private started = false;

  /** 接続を始めたあとに1回呼ぶ */
  async init(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      if (this.backend === 'android') await this.initAndroid();
      else await this.initDesktop();
    } catch (e) {
      console.warn('could not prepare notifications', commandErrorForLog(e));
    }
  }

  private async initAndroid(): Promise<void> {
    // 通知から開いたら、チャットを表示する（押したときの動作は lib/systemNotify.ts）
    await listenSystemOpen('android', () => this.openTarget());
    const { target } = await invokeNative<{ target?: unknown }>('notifier', 'take_launch_target');
    if (target) this.openTarget();

    // 初回は通知の許可を求める（Android 13 以降。2回目以降は何も出ない）
    await invokeNative('notifier', 'request_permission');
    await invokeNative('notifier', 'set_server', { serverUrl: getServerUrl() });
    await this.refresh();
    console.info(numbered(`[notify] android: ${JSON.stringify(this.android)}`));
  }

  private async initDesktop(): Promise<void> {
    await listenSystemOpen('desktop', () => this.openTarget());
    const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification');
    this.permission = (await isPermissionGranted()) ? 'granted' : await requestPermission();
    console.info(numbered(`[notify] notification permission: ${this.permission}`));
  }

  private openTarget(): void {
    ui.showMain('never');
  }

  /** Android の通知の状態を読み直す */
  async refresh(): Promise<void> {
    if (this.backend !== 'android') return;
    try {
      this.android = await invokeNative<AndroidStatus>('notifier', 'status');
    } catch (e) {
      console.warn('could not get the notification status', commandErrorForLog(e));
    }
  }

  async requestPermission(): Promise<void> {
    try {
      if (this.backend === 'android') {
        this.android = await invokeNative<AndroidStatus>('notifier', 'request_permission');
      } else {
        const { requestPermission } = await import('@tauri-apps/plugin-notification');
        this.permission = await requestPermission();
      }
    } catch (e) {
      ui.toast(`通知の許可を求められませんでした: ${errorMessage(e)}`, 'error');
    }
  }

  /** サーバー経由で自分に通知を送る（通知が届くまでの経路をまとめて確認する） */
  async sendSample(): Promise<void> {
    this.sendingSample = true;
    try {
      await api.sampleNotification();
    } catch (e) {
      ui.toast(`送信できませんでした: ${errorMessage(e)}`, 'error');
    } finally {
      this.sendingSample = false;
    }
  }

  /** サーバーの notify イベントを表示する */
  show(ev: NotifyEvent): void {
    const visible = document.visibilityState === 'visible';
    // 本文は残さない
    console.info(numbered(`[notify] received by the app: sample=${ev.sample} visible=${visible} focus=${document.hasFocus()} tab=${ui.tab}`));
    if (!ev.sample && this.isViewing()) return;

    if (this.backend === 'android') {
      // Pinohub から届く間は、システム通知はネイティブ側が出す
      const native = this.android?.delivery === 'ok';
      if (ev.sample ? native : !visible) return;
      this.toast(ev);
      return;
    }

    const away = !visible || !document.hasFocus();
    if ((ev.sample || away) && this.permission === 'granted') {
      if (this.showSystem(ev)) return;
    }
    if (visible) this.toast(ev);
  }

  /** 通知の対象（チャット）をいま画面で見ているか */
  private isViewing(): boolean {
    if (document.visibilityState !== 'visible') return false;
    // デスクトップでは、ウィンドウが見えていても別のアプリを使っていれば見ていないとみなす
    if (this.backend !== 'android' && !document.hasFocus()) return false;
    return ui.isMobile ? ui.tab === 'chat' : ui.tab !== 'settings' && ui.tab !== 'call';
  }

  private showSystem(ev: NotifyEvent): boolean {
    return sendSystemNote(this.backend, ev);
  }

  private toast(ev: NotifyEvent): void {
    const open = ev.sample ? undefined : { label: '開く', run: () => this.openTarget() };
    // 送った人が分かるときは、タイトルの文字の代わりにその人のアイコンを出し、本文だけを並べる
    const text = ev.from && ev.body ? ev.body : ev.body ? `${ev.title}: ${ev.body}` : ev.title;
    ui.toast(text, 'info', open, 8000, ev.from ?? undefined);
  }
}

export const notifications = new Notifications();
