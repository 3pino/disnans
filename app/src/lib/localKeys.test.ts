// localStorage / sessionStorage の規則を止める（本体のソースだけを読む。テストと test-support は除く。走査は土台の testing/localKeysScan）。
// 1. 直接の localStorage / sessionStorage は、共有パッケージの土台（@3pino/app-kit-web/core/storage。この走査の外）と、移行用の厳しい版（lib/desktopStorage.ts）だけ。
// 2. 本体が使う disnans.* のキーは、すべて lib/localKeys.ts に登録してある（動的なキーは prefix で当てる）。
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { directStorageUses, duplicateKeys, readSourceFiles, unregisteredKeys } from '@3pino/app-kit-web/testing/localKeysScan';
import { registeredKey, LOCAL_KEYS } from './localKeys';

const SRC = join(dirname(fileURLToPath(import.meta.url)), '..');
const FILES = readSourceFiles(SRC, { skipDirs: ['test-support'] });
/** 直接の localStorage を読んでよいファイル（src からの相対） */
const DIRECT_ALLOWED = new Set(['lib/desktopStorage.ts']);

describe('localStorage の直接の利用は、許された場所だけ', () => {
  it('走査は本体のソースを読めている（空振りで通らないように）', () => {
    expect(FILES.length).toBeGreaterThan(100);
    expect(FILES.some((f) => f.rel === 'lib/config.ts')).toBe(true);
  });

  it('lib/desktopStorage.ts 以外に、localStorage・sessionStorage のコードは無い', () => {
    expect(directStorageUses(FILES, DIRECT_ALLOWED)).toEqual([]);
  });

  it('移行用の厳しい版（desktopStorage）は、window.localStorage を直接読むことを許す（それ以外の規則は変えない）', () => {
    const d = FILES.find((f) => f.rel === 'lib/desktopStorage.ts');
    expect(d?.text).toContain('window.localStorage');
  });
});

describe('本体が使う disnans.* のキーは、すべて登録してある', () => {
  it('ソースの文字列のキーは、LOCAL_KEYS（完全一致か prefix）で当たる', () => {
    expect(unregisteredKeys(FILES, 'disnans.', LOCAL_KEYS)).toEqual([]);
  });

  it('登録の一覧に、同じキーが二度入っていない', () => {
    expect(duplicateKeys(LOCAL_KEYS)).toEqual([]);
  });

  it('既知のキーは、期待の種類で当たる（取り込みは legacy-import、プラグインは plugin）', () => {
    expect(registeredKey('disnans.plugin.voice.data')?.kind).toBe('legacy-import');
    expect(registeredKey('disnans.plugin.abc.data')?.kind).toBe('plugin');
    expect(registeredKey('disnans.keepWebViewResumed')).toBeUndefined();
    expect(registeredKey('disnans.nope')).toBeUndefined();
  });
});
