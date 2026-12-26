import { findRegisteredKey, type LocalKeyEntry } from '@3pino/app-kit-web/core/localKeys';

// localStorage / sessionStorage のキーの一覧（本体のコードが使うものすべて）。
// 読み書きは lib/storage.ts（getItem / setItem）を通す。ここに無いキーを使うと、test（localKeys.test.ts）が止める。
// kind:
// - cache: 再構成できるキャッシュ（サーバーの値のコピー）。消えても困らない
// - state: 利用者の状態（サーバー・デバイス・下書きなど）。消すと困る
// - flag: 値が 1 つだけの印（例: 写真の許可を一度尋ねたか）。開発用の隠しスイッチは持たない
// - legacy-import: 以前の保存先。読むのは一度の取り込みだけ。書かない（消さずに残す）
// - plugin: プラグインごとのデータ（キーは disnans.plugin.<id>.data）
// prefix: true は、そのキーで始まるキー（動的なキー）の一覧。完全一致の項目が先に当たる。

export type LocalKeyKind = 'cache' | 'state' | 'flag' | 'legacy-import' | 'plugin';

export type LocalKey = LocalKeyEntry<LocalKeyKind> & { scope: 'local' | 'session' };

export const LOCAL_KEYS: readonly LocalKey[] = [
  // ---- 利用者の状態 ----
  { key: 'disnans.pinohubServer', scope: 'local', owner: 'lib/stores/pinohubServer.svelte.ts', purpose: 'Pinohub から最後に受け取ったサーバーの URL', kind: 'state' },
  { key: 'disnans.previousServer', scope: 'local', owner: 'lib/stores/pinohubServer.svelte.ts', purpose: '1 つ前のサーバーの URL（下書きの引き継ぎに使う）', kind: 'state' },
  { key: 'disnans.devUser', scope: 'session', owner: 'lib/config.ts', purpose: '開発用のユーザー（DEV のみ。タブごと）', kind: 'state' },
  { key: 'disnans.forceMobile', scope: 'session', owner: 'lib/stores/ui.svelte.ts', purpose: 'モバイルの表示の強制（disnans dev mobile on）', kind: 'state' },
  { key: 'disnans.updateCheckedAt', scope: 'local', owner: 'App.svelte（土台の startUpdateWatch）', purpose: '最後に更新を確認した時刻', kind: 'state' },
  { key: 'disnans.updateNotifiedVersion', scope: 'local', owner: 'App.svelte（土台の startUpdateWatch）', purpose: '更新を通知した版', kind: 'state' },
  { key: 'disnans.deviceName', scope: 'local', owner: 'lib/stores/deviceSettings.svelte.ts', purpose: 'このデバイスの名前のコピー（正本は local/device.json。以前の版も読み書きする）', kind: 'state' },
  { key: 'disnans.draft.', prefix: true, scope: 'local', owner: 'lib/drafts.ts・lib/sharedStorage.ts', purpose: '打ちかけの文章（下書き）', kind: 'state' },
  { key: 'disnans.cameraFacing', scope: 'local', owner: 'lib/call/screen/store.svelte.ts', purpose: '最後に使ったカメラの向き（user・environment。無ければ外カメラ）', kind: 'state' },
  { key: 'disnans.recentImages.asked', scope: 'local', owner: 'lib/recentImagesNative.ts', purpose: '写真の許可を一度尋ねたか', kind: 'flag' },
  { key: 'disnans.update.messages', scope: 'local', owner: 'lib/updateRestart/messages.ts', purpose: 'What became of the unsent messages that were saved for an update', kind: 'state' },
  { key: 'disnans.update.held', scope: 'local', owner: 'lib/updateRestart/held.svelte.ts', purpose: 'What an update restored and waits for its server and user', kind: 'state' },
  { key: 'disnans.update.closed', scope: 'local', owner: 'lib/updateRestart/held.svelte.ts', purpose: 'The saved reply target and edit that were closed since', kind: 'state' },
  { key: 'disnans.update.files', scope: 'local', owner: 'lib/updateRestart/held.svelte.ts', purpose: 'The files the last save wrote into its restore data', kind: 'state' },
  { key: 'disnans.logSerial', scope: 'session', owner: 'lib/logSafe.ts', purpose: '診断ログの状態の行の連番（読み込み直しても続ける）', kind: 'state' },

  // ---- 再構成できるキャッシュ ----
  { key: 'disnans.prefs', scope: 'local', owner: 'lib/stores/prefs.svelte.ts', purpose: 'ユーザー共通の設定のキャッシュ（起動を速くする）', kind: 'cache' },
  { key: 'disnans.devicePrefs', scope: 'local', owner: 'lib/stores/deviceSettings.svelte.ts', purpose: 'このデバイスの設定のキャッシュ（起動を速くする）', kind: 'cache' },
  { key: 'disnans.customTheme.cache', scope: 'local', owner: 'lib/plugins/themes.svelte.ts', purpose: '独自テーマの CSS のキャッシュ（上限あり）', kind: 'cache' },
  { key: 'disnans.videoSizes', scope: 'local', owner: 'lib/videoSizes.ts', purpose: 'サムネイルを作った動画の縦横の大きさ（再表示のときに、最初から同じ形の枠にする。上限あり）', kind: 'cache' },
  { key: 'disnans.diagLog', scope: 'local', owner: 'lib/diagCapture.ts', purpose: '以前の版が診断ログを残した行（起動のときに削除する。レポートには入れない）', kind: 'cache' },


  // ---- プラグインのデータ ----
  { key: 'disnans.plugin.', prefix: true, scope: 'local', owner: 'lib/plugins/runtime.ts', purpose: 'プラグインごとのデータ（disnans.plugin.<id>.data）', kind: 'plugin' },

  // ---- 以前の保存先（読むだけ。取り込みのあと、消さずに残す） ----
  { key: 'disnans.server', scope: 'local', owner: '以前の版', purpose: '以前の版が保存したサーバーの URL（使わない。前の版に戻せるように残す）', kind: 'legacy-import' },
  { key: 'disnans.theme', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前のテーマ', kind: 'legacy-import' },
  { key: 'disnans.customTheme', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の独自テーマ', kind: 'legacy-import' },
  { key: 'disnans.navBarItems', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前のナビバーの項目', kind: 'legacy-import' },
  { key: 'disnans.navBarLabels', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前のナビバーの表示', kind: 'legacy-import' },
  { key: 'disnans.call.settings', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の通話の設定', kind: 'legacy-import' },
  { key: 'disnans.plugin.voice.data', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の通話プラグインの保存先', kind: 'legacy-import' },
  { key: 'disnans.plugin.screenshare.data', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の画面共有プラグインの保存先', kind: 'legacy-import' },
  { key: 'disnans.hideNavigationBar', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前のナビゲーションバーの表示', kind: 'legacy-import' },
  { key: 'disnans.orientation', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の画面の向き', kind: 'legacy-import' },
  { key: 'disnans.deviceKind', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前のデバイスの種類', kind: 'legacy-import' },
  { key: 'disnans.plugins.disabled', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の無効なプラグイン', kind: 'legacy-import' },
  { key: 'disnans.plugins.devDir', scope: 'local', owner: 'lib/settingsModel.ts（LEGACY）', purpose: '以前の開発用プラグインの場所', kind: 'legacy-import' },
  { key: 'disnans.explorer.dirs', scope: 'local', owner: 'lib/explorerDirs.ts（LEGACY_EXPLORER_KEYS）', purpose: '以前のフォルダごとの表示（取り込みのあと残す）', kind: 'legacy-import' },
  { key: 'disnans.explorer.view', scope: 'local', owner: 'lib/explorerDirs.ts（LEGACY_EXPLORER_KEYS）', purpose: '以前の表示方法（ルート）', kind: 'legacy-import' },
  { key: 'disnans.explorer.sort', scope: 'local', owner: 'lib/explorerDirs.ts（LEGACY_EXPLORER_KEYS）', purpose: '以前の並び順（ルート）', kind: 'legacy-import' },
];

/** キーに当たる登録（完全一致が先。無ければ、prefix で始まるもの）。登録が無ければ undefined（照合は @3pino/app-kit-web/core/localKeys） */
export function registeredKey(key: string): LocalKey | undefined {
  return findRegisteredKey(LOCAL_KEYS, key);
}
