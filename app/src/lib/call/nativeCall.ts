// 通話の、Android（Tauri の notifier プラグイン）側との橋渡し。Android 以外では何もしない。
// ([call] console lines reach the diagnostic log through lib/diagCapture.ts)
// - WebView は、通話の参加中は裏でも動かし続ける（参加のときに伝える）。

import { isAndroid, isTauri } from '../platform';
import { invokeNative } from '@3pino/app-kit-web/core/nativeInvoke';
import { commandErrorForLog } from '../logSafe';

function nativeAvailable(): boolean {
  return isTauri() && isAndroid();
}

/** 通話の参加時に呼ぶ（WebView を裏でも動かし続ける）。失敗しても通話は続ける */
export function setKeepWebViewResumed(): void {
  if (!nativeAvailable()) return;
  invokeNative('notifier', 'set_keep_web_view', { enabled: true }).catch((e) => console.warn('[call] could not send the WebView setting', commandErrorForLog(e)));
}
