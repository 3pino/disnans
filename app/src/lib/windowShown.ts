// デスクトップのウィンドウが見えているか（トレイに格納・最小化していない）。WebView2 は、どちらでも表示中の
// ままなので、Rust（src-tauri の window_shown.rs）から受ける。Wayland の最小化は、アプリには分からない

import { isAndroid, isTauri } from './platform';
import { errorForLog } from './logSafe';

/** Rust（window_shown.rs の EVENT）と同じ名前 */
export const WINDOW_SHOWN_EVENT = 'disnans:window-shown';

/** いまの値と、変わるたびに run を呼ぶ。戻り値の関数で外す。Android と Web では呼ばない */
export function onWindowShown(run: (shown: boolean) => void): () => void {
  if (!isTauri() || isAndroid()) return () => {};
  let off: (() => void) | undefined;
  let stopped = false;
  let told = false;
  void (async () => {
    const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);
    const unlisten = await listen<boolean>(WINDOW_SHOWN_EVENT, (e) => {
      told = true;
      run(e.payload);
    });
    if (stopped) return unlisten();
    off = unlisten;
    const shown = await invoke<boolean>('window_shown');
    // 問い合わせの後に届いた変化のほうが新しい
    if (!told && !stopped) run(shown);
  })().catch((e) => console.error('could not watch the window', errorForLog(e)));
  return () => {
    stopped = true;
    off?.();
  };
}
