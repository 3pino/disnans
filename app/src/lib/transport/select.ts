import { createTauriReadApi } from './tauri';
import { createTauriWriteApi, type WriteApi } from './write';
import { createTauriUploadApi, type UploadApi } from './upload';
import type { BridgeContext, Invoke, ReadApi } from './types';
import type { BodyMode } from './body';

export type ApiEnv = {
  /** 本体の渡し方（Android の WebView は base64） */
  bodyMode: BodyMode;
  invoke: Invoke;
  context: BridgeContext;
};

/** 読取の経路は Rust（Tauri）だけ */
export function selectReadApi(env: ApiEnv): ReadApi {
  return createTauriReadApi(env.invoke, env.context);
}

export type WriteApiChoice = { write: WriteApi; upload: UploadApi };

export function selectWriteApi(env: ApiEnv): WriteApiChoice {
  return {
    write: createTauriWriteApi(env.invoke, env.context, env.bodyMode),
    upload: createTauriUploadApi(env.invoke, env.context, undefined, env.bodyMode),
  };
}
