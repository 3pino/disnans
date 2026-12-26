// 接続できない原因を調べる処理と、直すための操作。表示の時期は lib/stores/outage.svelte.ts。
import { causeText, type Facts, type Fix, type Probe } from './connectionCause';
import { devUser, getServerUrl } from './config';
import { openPinohub } from './connection';
import { commandErrorForLog, numbered } from './logSafe';
import { isAndroid } from './platform';
import { client } from './stores/client.svelte';
import { NOTICE_MS, outage, type OutageDeps } from './stores/outage.svelte';
import { pinohubServer } from './stores/pinohubServer.svelte';
import { ui } from './stores/ui.svelte';
import { tauriInvoke } from './transport/tauri';

/** サーバーに 1 回尋ねる。アドレスがまだ無ければ null */
async function probeServer(): Promise<Probe | null> {
  const server = getServerUrl();
  if (!server) return null;
  return tauriInvoke<Probe>('api_probe', { args: { server, devUser } });
}

/** デバイスの状態。PC は、日時の設定を調べない */
async function readFacts(): Promise<Facts> {
  const assumed = { online: navigator.onLine, autoTime: true };
  if (!isAndroid()) return assumed;
  try {
    return await tauriInvoke<Facts>('plugin:notifier|connection_facts');
  } catch {
    return assumed;
  }
}

async function check(): Promise<{ probe: Probe | null; facts: Facts }> {
  pinohubServer.refresh();
  const [probe, facts] = await Promise.all([probeServer(), readFacts()]);
  // 原因の手がかりは、画面に出さず、診断の記録に残す
  console.info(numbered(`[chat] down: probe=${JSON.stringify(probe)} pinohub=${pinohubServer.server?.phase ?? '-'} online=${facts.online}`));
  return { probe, facts };
}

function fix(kind: Fix): void {
  if (kind === 'pinohub') {
    void openPinohub();
    return;
  }
  void tauriInvoke('plugin:notifier|open_settings', { target: kind }).catch((e) =>
    console.warn('could not open the settings', commandErrorForLog(e)),
  );
}

/** `outage.start` に渡すもの */
export function outageDeps(): OutageDeps {
  return {
    up: () => client.status === 'open',
    subscribe: (fn) => client.subscribeLink(fn),
    ready: () => client.ready,
    reconnect: () => client.reconnect(),
    server: () => pinohubServer.server,
    check,
    // 長い文も全部出す（`connection` の印。components/Toasts.svelte）
    notify: (text, action) => ui.toast(text, 'error', action, NOTICE_MS, { connection: true }),
    dismiss: (id) => ui.dismiss(id),
    fix,
    android: isAndroid(),
  };
}

/**
 * 切れているときの通話の参加を、通知 1 件で断る（断ったら true）。切れた直後（1.5 秒まで）は断らない:
 * 裏から戻った直後などは、すぐつながる
 */
export function refuseOfflineJoin(): boolean {
  if (outage.stage !== 'short' && outage.stage !== 'long') return false;
  const { view, fix: kind } = outage.shown;
  const why = view.busy ? '' : `。${causeText(view)}`;
  const action = kind && view.action ? { label: view.action, run: () => fix(kind) } : undefined;
  ui.toast(`通話に参加できません${why}`, 'error', action, NOTICE_MS, { connection: true });
  return true;
}

/** 設定の「接続」を開く（入力欄のアイコンから） */
export function openConnectionSettings(): void {
  ui.openSettings();
  // After the render
  setTimeout(() => document.querySelector('.settings-connection')?.scrollIntoView({ block: 'start' }), 0);
}
