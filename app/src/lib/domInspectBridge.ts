/** Connects the Tauri side of `disnans dom` (src-tauri/src/dom_inspect.rs) to the serializer. */
import {
  captureDomSnapshot,
  DOM_INSPECT_EVENT,
  DOM_INSPECT_REPLY_COMMAND,
  DOM_INSPECT_SET_ENABLED_COMMAND,
  DOM_INSPECT_STATUS_COMMAND,
  type DomInspectQuery,
  type WebDomReply,
} from './domInspect';
import { isAndroid, isTauri } from './platform';

export type DomInspectStatus = { enabled: boolean; envEnabled: boolean };

export function isDesktopDomInspectSupported(): boolean {
  return isTauri() && !isAndroid();
}

/** Answers inspection requests until the returned function is called. */
export async function startDomInspectBridge(): Promise<() => void> {
  if (!isDesktopDomInspectSupported()) return () => {};
  const { listen } = await import('@tauri-apps/api/event');
  const { invoke } = await import('@tauri-apps/api/core');
  return listen<DomInspectQuery & { id: string }>(DOM_INSPECT_EVENT, ({ payload }) => {
    let reply: WebDomReply;
    try {
      reply = captureDomSnapshot(document, payload);
    } catch (error) {
      reply = { ok: false, code: 'capture_failed', message: error instanceof Error ? error.message : String(error) };
    }
    void invoke(DOM_INSPECT_REPLY_COMMAND, { id: payload.id, reply }).catch((error) => console.warn('failed to reply to DOM inspection', error));
  });
}

export async function getDomInspectStatus(): Promise<DomInspectStatus> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<DomInspectStatus>(DOM_INSPECT_STATUS_COMMAND);
}

export async function setDomInspectEnabled(enabled: boolean): Promise<DomInspectStatus> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<DomInspectStatus>(DOM_INSPECT_SET_ENABLED_COMMAND, { enabled });
}
