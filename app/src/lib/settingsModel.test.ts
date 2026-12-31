import { describe, expect, it } from 'vitest';
import { DEVICE_DEFAULTS, fillDeviceDefaults, fillUserDefaults, joinModeOf, prefsResultOf } from './settingsModel';

describe('表示の補完（正規化は Rust。ここは足りない項目を既定で埋めるだけ）', () => {
  it('デバイスの補完は足りない項目だけ既定で埋め、値の型は直さない', () => {
    expect(fillDeviceDefaults({ deviceKind: 'laptop', extra: 1 })).toEqual({ ...DEVICE_DEFAULTS, deviceKind: 'laptop', extra: 1 });
    expect(fillDeviceDefaults({ orientation: 'sideways' }).orientation).toBe('sideways');
  });

  it('ユーザーの補完は既定で埋め、知らない項目は残す', () => {
    const v = fillUserDefaults({ theme: 'dark', future: true });
    expect(v).toMatchObject({ theme: 'dark', future: true, limitDb: -6, navBarItems: ['app:open-chat', 'app:open-settings'] });
    expect(fillUserDefaults({}).hotkeys).toEqual({});
  });

  it('Rust を通さない結果（ブラウザー）は raw をそのまま、view は既定で埋めたもの', () => {
    const r = prefsResultOf({ theme: 'light' });
    expect(r.raw).toEqual({ theme: 'light' });
    expect(r.view).toMatchObject({ theme: 'light' });
    expect(prefsResultOf('x')).toEqual({ raw: {}, view: fillUserDefaults({}) });
  });
});

// ---- 既定値が Rust の定義（tests/fixtures/prefs/defaults.json）と同じか ----
// 既定値の固定は fixture が正（Rust の defaults_match_the_fixture も同じファイルを読む）。
// TS の既定（ここの DEVICE_DEFAULTS・各モジュールの DEFAULT_*）が、その値と一致することを確かめる。
// 区分（ユーザー共通・デバイスごと・ローカル）は fixture に無いので、下の表で TS 側の区分と合わせる。

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DEFAULT_CALL_SETTINGS } from './call/pure';
import { DEFAULT_NAV_ITEMS } from './navBar';
import { DEFAULT_ENTER_KEYS } from './enterKeys';
import { DEFAULT_COMPOSER_MENU } from './composerMenu';
import { DEFAULT_ORIENTATION } from './orientation';
import { USER_KEYS, DEVICE_KEYS } from './settingsModel';

const FIXTURE = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../crates/client-core/tests/fixtures/prefs/defaults.json', import.meta.url)), 'utf8'),
) as { defaults: Record<string, unknown> };
const fixture = FIXTURE.defaults;

/** 区分（scope）ごとのキー。fixture の全項目を、どこか1つに分類する */
const SCOPE_OF: Record<string, 'user' | 'device' | 'local'> = {
  theme: 'user',
  customTheme: 'user',
  navBarItems: 'user',
  navBarLabels: 'user',
  joinMode: 'user',
  micVolume: 'user',
  outVolume: 'user',
  limiter: 'user',
  limitDb: 'user',
  hotkeys: 'user',
  slashNames: 'user',
  enterKeys: 'user',
  composerMenu: 'user',
  richComposer: 'user',
  formatButtons: 'user',
  inputId: 'device',
  output: 'device',
  deviceKind: 'device',
  hideNavigationBar: 'device',
  hapticsEnabled: 'device',
  orientation: 'device',
  pluginsDisabled: 'device',
  pluginsDevDir: 'device',
  screenShare: 'device',
  explorerDirs: 'device',
  server: 'local',
  devUser: 'local',
  updateCheckedAt: 'local',
  updateNotifiedVersion: 'local',
};

/** TS 側の既定（同じ値を読む先）。ユーザー共通・デバイスごと */
const TS_DEFAULTS: Record<string, unknown> = {
  theme: 'system',
  customTheme: null,
  navBarItems: DEFAULT_NAV_ITEMS,
  navBarLabels: {},
  joinMode: DEFAULT_CALL_SETTINGS.joinMode,
  micVolume: DEFAULT_CALL_SETTINGS.micVolume,
  outVolume: DEFAULT_CALL_SETTINGS.outVolume,
  limiter: DEFAULT_CALL_SETTINGS.limiter,
  limitDb: DEFAULT_CALL_SETTINGS.limitDb,
  hotkeys: {},
  slashNames: {},
  enterKeys: DEFAULT_ENTER_KEYS,
  composerMenu: DEFAULT_COMPOSER_MENU,
  richComposer: true,
  formatButtons: true,
  ...DEVICE_DEFAULTS,
  inputId: DEFAULT_CALL_SETTINGS.inputId,
  output: DEFAULT_CALL_SETTINGS.output,
  orientation: DEFAULT_ORIENTATION,
  explorerDirs: {},
};

describe('既定値は fixture（Rust の定義と同じ）と一致する', () => {
  it('fixture の全項目に区分がある（足し忘れ・消し忘れの検出）', () => {
    expect(Object.keys(SCOPE_OF).sort()).toEqual(Object.keys(fixture).sort());
  });

  it('区分の表は、TS の一覧（USER_KEYS・DEVICE_KEYS）と一致する', () => {
    const user = Object.keys(SCOPE_OF).filter((k) => SCOPE_OF[k] === 'user');
    const device = Object.keys(SCOPE_OF).filter((k) => SCOPE_OF[k] === 'device');
    // prefs の中のキーは USER_KEYS（テーマ・ナビ・通話）と、ほかの prefs（ホットキーなど）に分かれる
    for (const k of USER_KEYS) expect(user, k).toContain(k);
    expect(device.sort()).toEqual([...DEVICE_KEYS].sort());
  });

  it.each(Object.keys(fixture).filter((k) => k in TS_DEFAULTS).map((k) => [k] as const))('%s', (key) => {
    expect(TS_DEFAULTS[key]).toEqual(fixture[key]);
  });

  it('TS の既定が、fixture のすべての項目を覆う（ローカル項目を除く）', () => {
    const missing = Object.keys(fixture).filter((k) => SCOPE_OF[k] !== 'local' && !(k in TS_DEFAULTS));
    expect(missing).toEqual([]);
  });
});

describe('joinMode（参加時の状態）の読み方（Rust の normalize_user_prefs と同じ）', () => {
  it('uses a known value; a missing, null or unknown one is none (the safe side)', () => {
    expect(joinModeOf({ joinMode: 'mic' })).toBe('mic');
    expect(joinModeOf({ joinMode: 'speaker' })).toBe('speaker');
    expect(joinModeOf({})).toBe('none');
    expect(joinModeOf({ joinMode: null })).toBe('none');
    expect(joinModeOf({ joinMode: 'loud' })).toBe('none');
    expect(joinModeOf({ joinMode: true })).toBe('none');
  });

  it('the browser view (without Rust) reads it the same way', () => {
    expect(prefsResultOf({}).view.joinMode).toBe('none');
    expect(prefsResultOf({ joinMode: 'loud' }).view.joinMode).toBe('none');
    expect(fillUserDefaults({ joinMode: 'speaker' }).joinMode).toBe('speaker');
  });
});
