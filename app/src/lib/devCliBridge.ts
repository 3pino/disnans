/** The WebView side of `disnans dev` (src-tauri/src/dev_cli.rs). */
import { captureDom, type DomQuery } from './devDom';
import { isDesktopWindowsOrLinuxTauri } from './platform';
import { devCli } from './stores/devCli.svelte';

export const DEV_CLI_DOM_EVENT = 'dev-cli:dom-request';
export const DEV_CLI_STATE_EVENT = 'dev-cli:state-changed';
export const DEV_CLI_STATUS_COMMAND = 'dev_cli_status';
export const DEV_CLI_SET_ENABLED_COMMAND = 'dev_cli_set_enabled';
const DEV_CLI_CLAIM_COMMAND = 'dev_cli_claim_request';
export const DEV_CLI_SUBMIT_COMMAND = 'dev_cli_submit_result';

export type DevCliStatus = { enabled: boolean; envEnabled: boolean; mobile: boolean };

export function isDevCliSupported(): boolean {
  return isDesktopWindowsOrLinuxTauri();
}

export async function getDevCliStatus(): Promise<DevCliStatus> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<DevCliStatus>(DEV_CLI_STATUS_COMMAND);
}

/** Enabling asks the user with a native dialog; the returned state says what happened. */
export async function setDevCliEnabled(enabled: boolean): Promise<DevCliStatus> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<DevCliStatus>(DEV_CLI_SET_ENABLED_COMMAND, { enabled });
}

/** Answers DOM requests and follows the state until the returned function is called. */
export async function startDevCliBridge(): Promise<() => void> {
  if (!isDevCliSupported()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const { invoke } = await import('@tauri-apps/api/core');
  const stopDom = await listen<DomQuery & { requestId: string; nonce: string }>(DEV_CLI_DOM_EVENT, async ({ payload }) => {
    const { requestId, nonce } = payload;
    if (!await invoke<boolean>(DEV_CLI_CLAIM_COMMAND, { requestId, nonce }).catch(() => false)) return;
    let answer: unknown;
    try {
      answer = captureDom(document, payload);
    } catch {
      answer = { ok: false, code: 'internal_error' };
    }
    // A user can turn the feature off before this result arrives.
    await invoke(DEV_CLI_SUBMIT_COMMAND, { requestId, nonce, payload: answer }).catch(() => {});
  });
  const stopState = await listen<{ enabled: boolean }>(DEV_CLI_STATE_EVENT, ({ payload }) => {
    devCli.enabled = payload.enabled;
  });
  const status = await getDevCliStatus();
  devCli.enabled = status.enabled;
  // A reload while `dev mobile` is on keeps the touch styles
  if (status.mobile) document.documentElement.dataset.devMobile = 'true';
  return () => {
    stopDom();
    stopState();
  };
}
