// 短い振動（操作の合図）。仕組みは土台（@3pino/app-kit-web/core/haptics）と、tauri-kit の haptics プラグイン。
// ここで決めるのは、設定（Android の「操作時の振動」）との結び付けだけ。
// 設定は Android にだけある。Android 以外では、設定が何であっても振動の呼び出しを妨げない（従来どおり）。
import { createHaptics } from '@3pino/app-kit-web/core/haptics';
import { setHaptics } from '@3pino/ui-kit-web/haptics';
import { isAndroid } from './platform';
import { deviceSettings } from './stores/deviceSettings.svelte';

/** Android のネイティブ振動のコマンド（tauri-kit の haptics プラグイン。引数は { ms }） */
export const VIBRATE_COMMAND = 'plugin:haptics|vibrate';
export const SET_HAPTICS_COMMAND = 'plugin:haptics|set_enabled';

const haptics = createHaptics({
  isEnabled: () => !isAndroid() || deviceSettings.hapticsEnabled,
  subscribe: (notify) => deviceSettings.subscribe(notify),
});

/** WebView 自身の長押しの振動も、同じ設定で切り替える。起動時・設定変更・前面復帰時に同期する。 */
export const startHapticsPreferences = haptics.start;

export const vibrate = haptics.vibrate;

// 共有の UI 部品（並べ替えの長押しの合図）の振動を、この振動にする（Android ではネイティブ、設定でオフにできる）
setHaptics(vibrate);
