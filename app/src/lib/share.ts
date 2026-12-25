import { isAndroid, isTauri } from './platform';
import { invokeNative } from '@3pino/app-kit-web/core/nativeInvoke';
import { routeAndroidDrop } from './androidDnd';
import { shareInbox } from './stores/shareInbox.svelte';
import { ui } from './stores/ui.svelte';
import { commandErrorForLog } from './logSafe';

/**
 * 他のアプリの「共有」から disnans に渡されたファイル・テキストを受け取る（Android）。
 * notifier プラグインが content:// のファイルをアプリのキャッシュにコピーし、名前・MIME・パスだけを渡してくる。
 * 中身は専用のコマンド（read_shared_file）でバイナリのまま読み、File にして shareInbox に積む。
 * アプリを共有で起こしたとき（コールドスタート）は take_shared で、起動中に共有されたときは share イベントで受け取る。
 */

type SharedFile = { path: string; name: string; mime: string; size: number };
type Share = {
  files?: SharedFile[];
  text?: string;
  errors?: string[];
  source?: 'drop' | 'share';
  x?: number;
  y?: number;
};

async function toFile(f: SharedFile): Promise<File> {
  const { invoke } = await import('@tauri-apps/api/core');
  const buf = await invoke<ArrayBuffer>('read_shared_file', { path: f.path });
  return new File([buf], f.name, { type: f.mime });
}

function dropHitsChat(share: Share): boolean {
  if (typeof share.x !== 'number' || typeof share.y !== 'number') return true;
  if (typeof document === 'undefined' || typeof document.elementFromPoint !== 'function') return true;
  const top = document.elementFromPoint(share.x, share.y);
  return !!top?.closest('.chat-view');
}

async function receive(share: Share): Promise<void> {
  const isDrop = share.source === 'drop';
  if (isDrop && routeAndroidDrop(share)) return;
  const label = isDrop ? 'ドロップを受け取れませんでした' : '共有を受け取れませんでした';
  for (const err of share.errors ?? []) ui.toast(`${label}（${err}）`, 'error');
  if (isDrop && !dropHitsChat(share)) return;
  const files: File[] = [];
  for (const f of share.files ?? []) {
    try {
      files.push(await toFile(f));
    } catch (e) {
      ui.toast(`${label}（${f.name}: ${e instanceof Error ? e.message : String(e)}）`, 'error');
    }
  }
  if (files.length === 0 && !share.text) return;
  // OS share closes panels to show main chat; in-app drops attach to the visible chat Composer without closing panels.
  if (!isDrop) ui.showMain('always');
  shareInbox.push(files, share.text);
}

let started = false;

/** アプリの起動時に1回呼ぶ。Android 以外では何もしない */
export async function startShareReceiver(): Promise<void> {
  if (started || !isTauri() || !isAndroid()) return;
  started = true;
  try {
    const { addPluginListener } = await import('@tauri-apps/api/core');
    await addPluginListener<Share>('notifier', 'share', (s) => void receive(s));
    const { shares } = await invokeNative<{ shares?: Share[] }>('notifier', 'take_shared');
    for (const s of shares ?? []) await receive(s);
  } catch (e) {
    started = false;
    console.warn('could not start receiving shared content', commandErrorForLog(e));
  }
}
