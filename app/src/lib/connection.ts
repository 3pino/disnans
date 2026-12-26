// 接続（サーバーに届くか）の失敗の判断。起動時の取得・チャットの読み込みで使う。
// 届かなかった通信は、JS の fetch（ConnectionError）と、Tauri の Rust 経路（HttpError の code が timeout・network）の両方。

import { ConnectionError } from './transport/http';
import { HttpError } from './transport/httpError';

/** 届かなかった通信か（応答がない・つながらない） */
export function isConnectionFailure(e: unknown): boolean {
  if (e instanceof ConnectionError) return true;
  return e instanceof HttpError && (e.code === 'timeout' || e.code === 'network');
}

/** 失敗の原因を 1 行で（診断用）。例外の文、無ければ文字列 */
export function failureReason(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Pinohub を開く（PC は起動する。入っていなければダウンロードのページ） */
export async function openPinohub(): Promise<void> {
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('plugin:pinohub|open');
  } catch {
    // 開けなくても、画面はそのまま使える
  }
}
