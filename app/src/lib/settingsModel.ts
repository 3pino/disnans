/**
 * 設定の保存先の仕様（development/design/settings-storage.md・crates/client-core/src/view/settings.rs と合わせる）。
 *
 * - ユーザー共通（`/api/me/prefs`）: テーマ・選んだテーマ・ナビゲーションバーの項目と表示名・通話の機器によらない設定
 * - デバイスごと（`/api/me/devices/{id}/prefs`）: 通話の入力・出力の機器・デバイスの種類・ナビバーを隠す・画面の向き・プラグインの無効化・開発フォルダ
 * - ローカル（このデバイスだけ）: 接続先・開発用ユーザー・更新の確認・開発用のフラグ・下書き（ここには入れない）
 *
 * このファイルは純粋な部品だけ（読み書きは stores/prefs・stores/deviceSettings）。
 */

import { DEFAULT_NAV_ITEMS } from './navBar';
import { DEFAULT_CALL_SETTINGS, JOIN_MODES, type JoinMode } from './call/pure';
import { DEFAULT_ENTER_KEYS } from './enterKeys';
import { DEFAULT_COMPOSER_MENU } from './composerMenu';

export type Raw = Record<string, unknown>;

/**
 * 設定の読み書きの結果（Rust の api_prefs / api_set_prefs と、ブラウザの HTTP で同じ形）。
 * raw: サーバーの元のオブジェクト（保存するときの下地。知らない項目も残す）。
 * view: 表示に使う値（Rust が正規化したもの。ブラウザでは足りない項目を既定で埋めただけ）。
 */
export type PrefsResult = { raw: Raw; view: Raw };

export const THEME_CHOICES = ['system', 'light', 'dark'] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

/** ユーザー共通の項目（サーバーの prefs のキー） */
export const USER_KEYS = ['theme', 'customTheme', 'navBarItems', 'navBarLabels', 'joinMode', 'micVolume', 'outVolume', 'limiter', 'limitDb'] as const;
/** 通話の設定のうち、ユーザー共通のもの */
export const CALL_USER_KEYS = ['joinMode', 'micVolume', 'outVolume', 'limiter', 'limitDb'] as const;

/** The state on joining a call. A missing or unknown value is `none`, the safe side (as Rust's normalize_user_prefs reads it) */
export function joinModeOf(raw: Raw): JoinMode {
  const v = raw.joinMode;
  return (JOIN_MODES as readonly unknown[]).includes(v) ? (v as JoinMode) : 'none';
}

/** 通話の設定のうち、デバイスごとのもの */
export const CALL_DEVICE_KEYS = ['inputId', 'output'] as const;

/** デバイスごとの項目（サーバーのデバイスの prefs のキー） */
export const DEVICE_KEYS = ['inputId', 'output', 'deviceKind', 'hideNavigationBar', 'hapticsEnabled', 'orientation', 'pluginsDisabled', 'pluginsDevDir', 'screenShare', 'explorerDirs'] as const;

/** ユーザー共通の既定値（crates/client-core/src/view/settings.rs の DEFINITIONS と同じ。ブラウザの表示の補完だけに使う） */
export function userDefaults(): Raw {
  return {
    theme: 'system',
    customTheme: null,
    navBarItems: [...DEFAULT_NAV_ITEMS],
    navBarLabels: {},
    joinMode: DEFAULT_CALL_SETTINGS.joinMode,
    micVolume: DEFAULT_CALL_SETTINGS.micVolume,
    outVolume: DEFAULT_CALL_SETTINGS.outVolume,
    limiter: DEFAULT_CALL_SETTINGS.limiter,
    limitDb: DEFAULT_CALL_SETTINGS.limitDb,
    hotkeys: {},
    slashNames: {},
    enterKeys: { ...DEFAULT_ENTER_KEYS },
    composerMenu: { ...DEFAULT_COMPOSER_MENU },
    richComposer: true,
    formatButtons: true,
  };
}

/** 表示の値の補完（足りない項目だけ既定で埋める。値の型は直さない。直すのは Rust の正規化） */
export function fillUserDefaults(raw: Raw): Raw {
  return { ...userDefaults(), ...raw, joinMode: joinModeOf(raw) };
}

/** Rust を通さない（ブラウザの開発）ときの設定の結果。raw はそのまま、view は既定で埋めたもの */
export function prefsResultOf(raw: unknown): PrefsResult {
  const o = isObject(raw) ? raw : {};
  return { raw: o, view: fillUserDefaults(o) };
}

/** デバイスの既定値（crates/client-core/src/view/settings.rs の DEFINITIONS と同じ） */
export const DEVICE_DEFAULTS: Readonly<Raw> = Object.freeze({
  inputId: '',
  output: null,
  deviceKind: null,
  hideNavigationBar: false,
  hapticsEnabled: true,
  orientation: 'auto',
  pluginsDisabled: [],
  pluginsDevDir: null,
  // 未設定は null（既定の値は表示側で決める。保存の有無を区別するため）
  screenShare: null,
  // フォルダごとの表示・並び順（このデバイス）。既定は空（決めていないフォルダは上のフォルダに従う）
  explorerDirs: {},
});

function isObject(v: unknown): v is Raw {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** デバイスの設定の表示の補完（足りない項目だけ既定で埋める。型は直さない。直すのは Rust の正規化） */
export function fillDeviceDefaults(raw: Raw): Raw {
  return { ...DEVICE_DEFAULTS, ...raw };
}

/** 設定の変更の失敗などを、利用者に表示するための関数（App が起動時に差し替える。既定は console） */
let settingsErrorHandler: (text: string) => void = (text) => console.error(text);

export function setSettingsErrorHandler(fn: (text: string) => void): void {
  settingsErrorHandler = fn;
}

export function reportSettingsError(text: string): void {
  settingsErrorHandler(text);
}
