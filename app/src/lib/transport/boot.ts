import { devUser, getServerUrl } from '../config';
import { capabilities } from '../platform';
import { selectReadApi, selectWriteApi, type ApiEnv, type WriteApiChoice } from './select';
import type { ChatTransport } from './chat';
import { createTauriChatTransport } from './tauriChat';
import { tauriInvoke } from './tauri';
import type { BridgeContext, ReadApi } from './types';

const bridgeContext = (): BridgeContext => ({ server: () => getServerUrl(), devUser });

export function currentBootEnv(): ApiEnv {
  return {
    bodyMode: capabilities().bodyMode,
    invoke: tauriInvoke,
    context: bridgeContext(),
  };
}

export function bootReadApi(env: ApiEnv = currentBootEnv()): ReadApi {
  return selectReadApi(env);
}

export function bootWriteApi(env: ApiEnv = currentBootEnv()): WriteApiChoice {
  return selectWriteApi(env);
}

/** enabled: Rust 経路を持つ環境か（capabilities().rustApi） */
export type ChatBootEnv = {
  enabled: boolean;
  invoke: typeof tauriInvoke;
  context: BridgeContext;
  log?: (message: string) => void;
};

export function currentChatBootEnv(): ChatBootEnv {
  return {
    enabled: capabilities().rustApi,
    invoke: tauriInvoke,
    context: bridgeContext(),
    log: (message) => console.info(message),
  };
}

/** Rust 経路を持つ環境（Windows・Linux・Android の Tauri）以外はチャットなし（null。JS の WebSocket は使わない） */
export function bootChatTransport(env: ChatBootEnv = currentChatBootEnv()): ChatTransport | null {
  if (!env.enabled) {
    env.log?.('[disnans] chat transport: none');
    return null;
  }
  env.log?.('[disnans] chat transport: rust');
  return createTauriChatTransport(env.invoke, env.context);
}
