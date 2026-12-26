// デスクトップは、ウィンドウを閉じても隠すだけで、画面は動き続ける（src-tauri の lib.rs）。
// WebView に隠れたことが伝わるとは限らないので、閉じたことは Rust のイベントで受ける

import { isTauri } from './platform';
import { errorForLog } from './logSafe';

/** Rust（lib.rs の WINDOW_CLOSED_EVENT）と同じ名前 */
export const WINDOW_CLOSED_EVENT = 'disnans:window-closed';

/** ウィンドウを閉じたら呼ぶ。戻り値の関数で外す */
export function onWindowClosed(run: () => void): () => void {
  if (!isTauri()) return () => {};
  let off: (() => void) | undefined;
  let stopped = false;
  void import('@tauri-apps/api/event')
    .then(({ listen }) => listen(WINDOW_CLOSED_EVENT, () => run()))
    .then((unlisten) => {
      if (stopped) unlisten();
      else off = unlisten;
    })
    .catch((e) => console.error('could not listen for the closed window', errorForLog(e)));
  return () => {
    stopped = true;
    off?.();
  };
}
