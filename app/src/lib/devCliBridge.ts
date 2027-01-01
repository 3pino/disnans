/** The WebView side of `disnans dev` (src-tauri/src/dev_cli.rs). */
import { captureDom, type DomQuery } from './devDom';
import { isDesktopWindowsOrLinuxTauri } from './platform';
import { runSlashCommand } from './slashCommands.svelte';
import { ui } from './stores/ui.svelte';

export const DEV_CLI_DOM_EVENT = 'dev-cli:dom-request';
export const DEV_CLI_MOBILE_EVENT = 'dev-cli:mobile-request';
const DEV_CLI_CLAIM_COMMAND = 'dev_cli_claim_request';
const DEV_CLI_SUBMIT_COMMAND = 'dev_cli_submit_result';

type Ids = { requestId: string; nonce: string };
type MobileQuery = { action: 'status' | 'on' | 'off' };

/** Answers requests until the returned function is called. */
export async function startDevCliBridge(): Promise<() => void> {
  if (!isDesktopWindowsOrLinuxTauri()) return () => {};
  // `disnans dev eval` runs a command of a plugin with it, as typed in the composer (`disnans plugin guide`)
  (window as unknown as { __DISNANS_DEV_RUN__?: (name: string, args?: string) => Promise<void> }).__DISNANS_DEV_RUN__ =
    (name, args = '') => runSlashCommand(name, args);
  const { listen } = await import('@tauri-apps/api/event');
  const { invoke } = await import('@tauri-apps/api/core');
  const answer = <T>(event: string, run: (query: T) => unknown) =>
    listen<T & Ids>(event, async ({ payload }) => {
      const { requestId, nonce } = payload;
      if (!await invoke<boolean>(DEV_CLI_CLAIM_COMMAND, { requestId, nonce }).catch(() => false)) return;
      let result: unknown;
      try {
        result = run(payload);
      } catch {
        result = { ok: false, code: 'internal_error' };
      }
      // The app may have given up on the request before this result arrives.
      await invoke(DEV_CLI_SUBMIT_COMMAND, { requestId, nonce, payload: result }).catch(() => {});
    });
  const stopDom = await answer<DomQuery>(DEV_CLI_DOM_EVENT, (query) => captureDom(document, query));
  const stopMobile = await answer<MobileQuery>(DEV_CLI_MOBILE_EVENT, ({ action }) => {
    if (action !== 'status') ui.forceMobile(action === 'on');
    return { forced: ui.mobileForced, is_mobile: ui.isMobile };
  });
  return () => {
    stopDom();
    stopMobile();
  };
}
