// 全アプリ共通のテーマ（PC。works の docs/themes.md）。Android は、サーバーに配布したテーマ（plugins/themes.svelte.ts）のまま。

import { ThemeStore } from '@3pino/app-kit-web/theme';
import { isDesktopWindowsOrLinuxTauri } from './platform';
import { api } from './api';
import { client } from './stores/client.svelte';
import { prefs } from './stores/prefs.svelte';
import type { PluginInfo } from './protocol/PluginInfo';
import type { DevPlugin } from './plugins/host.svelte';
import { errorForLog } from './logSafe';

export const sharedTheme = new ThemeStore('disnans');

export function usesSharedTheme(): boolean {
  return isDesktopWindowsOrLinuxTauri();
}

/** この起動で取り込んだか */
let takenOver = false;

/**
 * サーバーに置いていたテーマ（自分が配布したものと、使用中のもの）をファイルにする。使用中のテーマは Disnans のテーマになる。
 * 使用中のテーマが開発用フォルダにあれば、そちらを取り込む（以前も、そちらを適用していた）。
 * 一度取り込んだものは、プラグインが飛ばす（削除や選択の変更が、戻らないように）。サーバーの値は変えない
 */
export async function takeOverThemes(server: readonly PluginInfo[], dev: readonly DevPlugin[], devReady: boolean): Promise<void> {
  const me = client.me?.id;
  // 使用中のテーマはサーバーの設定を、開発用のものはフォルダを読んでから分かる
  if (takenOver || !devReady || !me || !prefs.fromServer) return;
  const selected = prefs.customTheme;
  const inFolder = dev.find((d) => d.kind === 'theme' && d.manifest?.id === selected);
  const local =
    inFolder?.manifest && inFolder.theme !== null
      ? { id: inFolder.manifest.id, name: inFolder.manifest.name, css: inFolder.theme }
      : null;
  const mine = server.filter(
    (p) => p.type === 'theme' && p.id !== local?.id && (p.updated_by === me || p.id === selected),
  );
  if (!local && mine.length === 0) return;
  takenOver = true;
  try {
    const themes = await Promise.all(
      mine.map(async (p) => ({ id: p.id, name: p.name, css: await api.pluginFile(p.id, 'theme.css', p.hash) })),
    );
    if (local) themes.unshift(local);
    if (!(await sharedTheme.importThemes(themes, selected))) takenOver = false;
  } catch (e) {
    // 次の読み込みで、もう一度取り込む
    takenOver = false;
    console.warn('could not take over the themes', errorForLog(e));
  }
}
