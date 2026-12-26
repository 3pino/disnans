import type { CreateSession } from '../protocol/CreateSession';
import type { MarkRead } from '../protocol/MarkRead';
import type { Message } from '../protocol/Message';
import type { PluginInfo } from '../protocol/PluginInfo';
import type { PluginNotify } from '../protocol/PluginNotify';
import type { PluginPostMessage } from '../protocol/PluginPostMessage';
import type { PluginVisibility } from '../protocol/PluginVisibility';
import type { ReadMarker } from '../protocol/ReadMarker';
import type { Session } from '../protocol/Session';
import type { UpdateMe } from '../protocol/UpdateMe';
import type { UpdateSession } from '../protocol/UpdateSession';
import type { User } from '../protocol/User';
import { HttpError } from './httpError';
import { toBridgeError } from './tauri';
import type { BridgeContext, Invoke } from './types';
import { encodeBody, type BodyMode } from './body';
import type { PrefsResult } from '../settingsModel';

/**
 * 書込 REST の経路（契約 .pi/step4-ipc-contract.md §9）。`api` の書込メソッドと同じ引数・戻り値。
 *
 * 原則（二重送信防止）:
 * - 自動リトライはしない。失敗は呼び出し元へ返す。
 * - 非冪等の書込（NON_IDEMPOTENT に挙げたもの）は、status の無い失敗（接続前・送信後の区別なし）を
 *   結果不明（UNKNOWN_OUTCOME）として返す。成功にも未送信にもしない。
 */
export interface WriteApi {
  updateMe(body: UpdateMe): Promise<User>;
  setAvatar(file: Blob, fileName: string): Promise<User>;
  clearAvatar(): Promise<User>;
  setPrefs(prefs: Record<string, unknown>): Promise<PrefsResult>;
  sampleNotification(): Promise<void>;
  markRead(body: MarkRead): Promise<ReadMarker>;
  /** Takes back a send with no answer. `posted`: it had been posted. When not, the server never posts it */
  cancelSend(clientId: string): Promise<{ posted: boolean }>;
  deletePlugin(id: string): Promise<void>;
  publishPlugin(files: { name: string; data: Blob }[], visibility: PluginVisibility): Promise<PluginInfo>;
  pluginPostMessage(id: string, body: PluginPostMessage): Promise<Message>;
  pluginNotify(id: string, body: PluginNotify): Promise<void>;
  createSession(body: CreateSession): Promise<Session>;
  updateSession(id: string, body: UpdateSession): Promise<Session>;
}

/** 非冪等の書込で、結果が分からない失敗の code（表示文は errors.ts） */
export const UNKNOWN_OUTCOME = 'unknown_outcome';

/** 非冪等の書込（同じ要求を二度送ると二度効く）。status の無い失敗は UNKNOWN_OUTCOME になる */
export const NON_IDEMPOTENT = new Set(['sampleNotification', 'publishPlugin', 'pluginPostMessage', 'pluginNotify', 'createSession']);

/** raw body の付随情報（契約 §9.3）: ヘッダー x-disnans-args = encodeURIComponent(JSON.stringify(args)) */
export function argsHeader(args: Record<string, unknown>): Record<string, string> {
  return { 'x-disnans-args': encodeURIComponent(JSON.stringify(args)) };
}

/** 送信前に止まったことが分かる失敗（非冪等でも結果不明ではない） */
const PRE_SEND_CODES = new Set(['network', 'timeout', 'invalid_request']);

/** 書込の reject を HttpError にする。非冪等で status が無く、送信前と分からないものは結果不明 */
export function writeError(e: unknown, nonIdempotent: boolean): HttpError {
  const err = toBridgeError(e);
  if (nonIdempotent && err.status === 0 && !PRE_SEND_CODES.has(err.code)) {
    return new HttpError(0, UNKNOWN_OUTCOME, 'サーバーから応答がありませんでした');
  }
  return err;
}

/** 書込 REST の Tauri 実装。コマンド名は契約 §9.2（添付・アバター・公開は §9.3 の raw body） */
export function createTauriWriteApi(invoke: Invoke, ctx: BridgeContext, bodyMode: BodyMode = 'raw'): WriteApi {
  const call = async <T>(command: string, extra: Record<string, unknown>, nonIdempotent: boolean): Promise<T> => {
    try {
      return await invoke<T>(command, { args: { server: ctx.server(), devUser: ctx.devUser, ...extra } });
    } catch (e) {
      throw writeError(e, nonIdempotent);
    }
  };
  // raw body（§9.3）: バイト列は raw body、メタは x-disnans-args ヘッダー
  const raw = async <T>(command: string, body: Uint8Array, extra: Record<string, unknown>, nonIdempotent: boolean): Promise<T> => {
    try {
      return await invoke<T>(command, encodeBody(body, bodyMode), { headers: argsHeader({ server: ctx.server(), devUser: ctx.devUser, ...extra }) });
    } catch (e) {
      throw writeError(e, nonIdempotent);
    }
  };
  const bytes = async (b: Blob) => new Uint8Array(await b.arrayBuffer());
  return {
    updateMe: (body) => call('api_update_me', { body }, false),
    setAvatar: async (file, fileName) =>
      raw('api_set_avatar', await bytes(file), { fileName, mime: file.type || null }, false),
    clearAvatar: () => call('api_clear_avatar', {}, false),
    setPrefs: (prefs) => call<PrefsResult>('api_set_prefs', { body: prefs }, false),
    sampleNotification: () => call('api_sample_notification', {}, true),
    markRead: (body) => call('api_mark_read', { body }, false),
    cancelSend: (clientId) => call('api_cancel_send', { id: clientId }, false),
    deletePlugin: (id) => call('api_delete_plugin', { id }, false),
    publishPlugin: async (files, visibility = 'public') => {
      // 各ファイルを parts の順に1つの raw body へ連結する（size 合計 = 本体の長さ）
      const parts = await Promise.all(files.map((f) => bytes(f.data)));
      const body = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
      let off = 0;
      for (const p of parts) {
        body.set(p, off);
        off += p.byteLength;
      }
      const meta = files.map((f, i) => ({ name: f.name, size: parts[i].byteLength }));
      return raw('api_create_plugin', body, { visibility, parts: meta }, true);
    },
    pluginPostMessage: (id, body) => call('api_plugin_post_message', { id, body }, true),
    pluginNotify: (id, body) => call('api_plugin_notify', { id, body }, true),
    createSession: (body) => call('api_create_session', { body }, true),
    updateSession: (id, body) => call('api_update_session', { id, body }, false),
  };
}
