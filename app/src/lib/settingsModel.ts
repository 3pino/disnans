/**
 * 設定の保存先の決まり（development/design/settings-storage.md・crates/client-core/src/view/settings.rs と合わせる）。
 *
 * - ユーザー共通（`/api/me/prefs`）: テーマ・選んだテーマ・ナビゲーションバーの項目と表示名・通話の機器によらない設定
 * - デバイスごと（`/api/me/devices/{id}/prefs`）: 通話の入力・出力の機器・デバイスの種類・ナビバーを隠す・画面の向き・プラグインの無効化・開発フォルダ
 * - ローカル（このデバイスだけ）: 接続先・開発用ユーザー・更新の確認・開発用のフラグ・下書き（ここには入れない）
 *
 * このファイルは純粋な部品だけ（読み書きは stores/prefs・stores/deviceSettings）。
 * 以前の localStorage の値は、サーバーに無いときだけ一度取り込む（legacy*Values）。
 */

import { DEFAULT_NAV_ITEMS } from './navBar';
import { DEFAULT_CALL_SETTINGS, JOIN_MODES, type JoinMode } from './call/pure';
import { DEFAULT_ENTER_KEYS } from './enterKeys';
import { DEFAULT_COMPOSER_MENU } from './composerMenu';
import type { ScreenSettingsValue } from './call/screen/types';
import { legacyExplorerDirs } from './legacyExplorer';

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

/**
 * 参加したときの状態（joinMode）。Rust の normalize_user_prefs（join_mode_from_legacy）と同じ読み方。
 * joinMode が無い・null のときは、古い真偽値 joinMuted から読み替える（true → mic、それ以外 → none）。
 * joinMode が知らない値なら none（安全な側）。元のオブジェクトの joinMuted は消さない。
 */
export function joinModeOf(raw: Raw): JoinMode {
  const v = raw.joinMode;
  if (v === undefined || v === null) return raw.joinMuted === true ? 'mic' : 'none';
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
  };
}

/** 表示の値の補完（足りない項目だけ既定で埋める。値の型は直さない。直すのは Rust の正規化） */
export function fillUserDefaults(raw: Raw): Raw {
  // joinMode は古い joinMuted からの読み替えを含めて決める（既定の none で埋めない）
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

/** 以前の localStorage の保存先（読むだけ）。値は文字列（JSON のものは JSON 文字列） */
export const LEGACY = {
  theme: 'disnans.theme',
  customTheme: 'disnans.customTheme',
  navBarItems: 'disnans.navBarItems',
  navBarLabels: 'disnans.navBarLabels',
  call: 'disnans.call.settings',
  callVoice: 'disnans.plugin.voice.data',
  /** 画面共有の古いプラグインの保存先（JSON）。移行のあと、消さずに残す */
  screenShare: 'disnans.plugin.screenshare.data',
  hideNavigationBar: 'disnans.hideNavigationBar',
  orientation: 'disnans.orientation',
  deviceKind: 'disnans.deviceKind',
  pluginsDisabled: 'disnans.plugins.disabled',
  pluginsDevDir: 'disnans.plugins.devDir',
} as const;

export type LegacyRead = (key: string) => string | null;

/** 保存された JSON を読む。読めなければ undefined（無いのと同じ扱い） */
function readJson(read: LegacyRead, key: string): unknown {
  const raw = read(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

function isObject(v: unknown): v is Raw {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 通話の古い保存先（新しいものが無ければ引き継ぐ）の中身。オブジェクトでなければ null */
function legacyCall(read: LegacyRead): Raw | null {
  const v = read(LEGACY.call) !== null ? readJson(read, LEGACY.call) : readJson(read, LEGACY.callVoice);
  return isObject(v) ? v : null;
}

/**
 * 以前の localStorage から、ユーザー共通の値を読む（あったものだけ。無いものは含めない）。
 * 値は型を見ずにそのまま入れる。保存のあとの表示は Rust が正規化する（段 E。TS では直さない）
 */
export function legacyUserValues(read: LegacyRead): Raw {
  const out: Raw = {};
  const theme = read(LEGACY.theme);
  if (theme !== null) out.theme = theme;
  const custom = read(LEGACY.customTheme);
  if (custom !== null && custom !== '') out.customTheme = custom;
  const items = readJson(read, LEGACY.navBarItems);
  if (Array.isArray(items)) out.navBarItems = items;
  const labels = readJson(read, LEGACY.navBarLabels);
  if (isObject(labels)) out.navBarLabels = labels;
  const call = legacyCall(read);
  if (call) {
    for (const k of CALL_USER_KEYS) if (k !== 'joinMode' && k in call) out[k] = call[k];
    if ('joinMode' in call || 'joinMuted' in call) out.joinMode = joinModeOf(call);
  }
  return out;
}

/** 以前の localStorage から、デバイスごとの値を読む（あったものだけ） */
export function legacyDeviceValues(read: LegacyRead): Raw {
  const out: Raw = {};
  const hide = read(LEGACY.hideNavigationBar);
  if (hide !== null) out.hideNavigationBar = hide === '1';
  const orientation = read(LEGACY.orientation);
  if (orientation !== null) out.orientation = orientation;
  const kind = read(LEGACY.deviceKind);
  if (kind !== null) out.deviceKind = kind;
  const disabled = readJson(read, LEGACY.pluginsDisabled);
  if (Array.isArray(disabled)) out.pluginsDisabled = disabled.filter((x): x is string => typeof x === 'string');
  const dir = read(LEGACY.pluginsDevDir);
  if (dir !== null && dir.trim() !== '') out.pluginsDevDir = dir.trim();
  // フォルダごとの表示（古い保存。取り込みは、サーバーに値が無いときだけ deviceSettings が行う）
  const explorer = legacyExplorerDirs(read);
  if (explorer !== null) out.explorerDirs = explorer;
  const call = legacyCall(read);
  if (call) {
    for (const k of CALL_DEVICE_KEYS) if (k in call) out[k] = call[k];
  }
  return out;
}

/** 画面共有の古い画質の名前（読み替え） */
const LEGACY_SCREEN_QUALITY: Readonly<Record<string, string>> = { low: 'p480', standard: 'p720', high: 'p1080' };

/**
 * 古い画面共有プラグインの保存先から、設定の値を作る（移行の元。無い・オブジェクトでなければ null）。
 * 古い版の parseSettings と同じ読み方（fps は 5・20、画質の古い名前は読み替え、外れた項目は既定）。
 */
export function legacyScreenShare(read: LegacyRead): ScreenSettingsValue | null {
  const v = readJson(read, LEGACY.screenShare);
  if (!isObject(v)) return null;
  const fps = v.fps === 20 ? 20 : 5;
  const q = typeof v.quality === 'string' && Object.hasOwn(LEGACY_SCREEN_QUALITY, v.quality) ? LEGACY_SCREEN_QUALITY[v.quality] : v.quality;
  const quality = q === 'p480' || q === 'p720' || q === 'p1080' ? q : 'p720';
  const color = v.color === 'c256' || v.color === 'gray' ? v.color : 'full';
  return { fps, quality, color };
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
