// アプリ自身のアップデートの状態（土台 @3pino/app-kit-web/updater の Updater を、Tauri の仕組みでつないだもの）
import { Updater } from '@3pino/app-kit-web/updater';
import { isTauri } from '../platform';
import { tauriUpdateBackend } from '../updateBackend';
import { ui } from './ui.svelte';

export { RELEASES_URL } from '../updateBackend';
export type { UpdateState } from '@3pino/app-kit-web/updater';

// Asks only when work is in progress (a call, a send)
export const updater = new Updater(tauriUpdateBackend(), isTauri(), { confirm: (o) => ui.confirm(o) });
