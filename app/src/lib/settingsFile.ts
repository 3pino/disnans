// PC の `settings.jsonc` の手編集。監視のイベント（works-config-*。監視は src-tauri の client_storage）を受けて、
// 接続先を読み直すか、読めないことを伝える。
import { subscribeConfigFile, type ConfigEventSource } from '@3pino/app-kit-web/core/configFile';
import { commandErrorForLog } from './logSafe';
import { tauriInvoke } from './transport/tauri';

export type SettingsStatus = {
  /** `settings.jsonc`（以前の場所を使っている間は null） */
  path: string | null;
  /** 読めない理由 */
  error: string | null;
  /** 保存先を開いたときの記録（診断ログに残す） */
  notice: string | null;
};

export type SettingsFileHandlers = {
  /** 中身が変わった */
  changed: () => void;
  /** 読めない */
  broken: (reason: string) => void;
};

export type SettingsFilePort = {
  status: () => Promise<SettingsStatus>;
  /** テスト用。省くと Tauri のイベント */
  events?: ConfigEventSource;
};

const tauriPort: SettingsFilePort = {
  status: () => tauriInvoke<SettingsStatus>('client_settings_status'),
};

/** 起動のときに 1 回呼ぶ。返り値で監視をやめる */
export async function watchSettingsFile(handlers: SettingsFileHandlers, port: SettingsFilePort = tauriPort): Promise<() => void> {
  const first = await port.status();
  if (first.notice) console.warn(`[storage] ${first.notice}`);
  if (first.error) handlers.broken(first.error);
  if (!first.path) return () => {};
  const check = async () => {
    const { error } = await port.status();
    if (error) handlers.broken(error);
    else handlers.changed();
  };
  const onEvent = () => void check().catch((e: unknown) => console.warn('could not check settings.jsonc', commandErrorForLog(e)));
  return subscribeConfigFile({ path: first.path, onChange: onEvent, onError: onEvent, events: port.events });
}
