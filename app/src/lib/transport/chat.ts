import type { ClientEvent } from '../protocol/ClientEvent';
import type { Message } from '../protocol/Message';
import type { ServerEvent } from '../protocol/ServerEvent';
import type { User } from '../protocol/User';

/** チャット WS の Rust 経路。実装は tauriChat.ts */

/** Rust のチャット接続が JS へ流す項目（Tauri Channel。順序は保証される） */
export type ChatItem =
  | { kind: 'connecting'; attempt: number }
  /** `dedupesClientId`: the server posts a resent client_id once */
  | { kind: 'connected'; generation: number; me: User; users: User[]; dedupesClientId?: boolean }
  | { kind: 'event'; generation: number; event: ServerEvent }
  | { kind: 'gap'; generation: number; reason: string }
  | { kind: 'failed'; reason: string; httpStatus: number | null };

export type UnknownReason =
  | { kind: 'disconnected' }
  | { kind: 'timeout' }
  | { kind: 'writeFailed' }
  | { kind: 'serverError'; code: string; message: string };

/** 送信の結果（ChatSession の SendOutcome と1対1） */
export type SendOutcome =
  | { outcome: 'confirmed'; clientId: string; message: Message }
  | { outcome: 'rejected'; clientId: string; code: string; message: string }
  | { outcome: 'unknown'; clientId: string; reason: UnknownReason }
  /** Nothing was written. `offline`: only for want of a connection, so sending it later is right */
  | { outcome: 'notSent'; reason: string; offline?: boolean };

export type MessageDraft = {
  clientId: string;
  body: string;
  attachmentIds: string[];
  replyTo: string | null;
  silent: boolean;
  /** Written before: written again only to a server that posts a client_id once */
  resend?: boolean;
};

/**
 * Rust の chat_emit で送る書込。サーバーは ack を返さない。
 * 通話（参加・退出・状態・キック・音声）も含む: 通話の参加者はサーバーが「送った接続」で覚えるので、
 * 通話の送信はすべて同じ Rust 接続から出す。
 * message.send は chat_send で送り、ping は Rust の接続が送る。
 */
export type ChatEmitEvent = Exclude<ClientEvent, { type: 'message.send' | 'ping' }>;

/** ClientEvent に型を足すと、ここに書くまで型の検査が失敗する（書き忘れると、client.send が送らない） */
const CHAT_EMITS: Record<ChatEmitEvent['type'], true> = {
  'message.edit': true,
  'message.delete': true,
  'reaction.add': true,
  'reaction.remove': true,
  'session.emit': true,
  'session.open': true,
  'session.close': true,
  'plugin.emit': true,
  'call.join': true,
  'call.leave': true,
  'call.alive': true,
  'call.update': true,
  'call.kick': true,
  'call.emit': true,
};
const CHAT_EMIT_TYPES: ReadonlySet<string> = new Set(Object.keys(CHAT_EMITS));

export function isChatEmit(ev: ClientEvent): ev is ChatEmitEvent {
  return CHAT_EMIT_TYPES.has(ev.type);
}

/** chat_emit の reject。ApiBridgeError と違い status は無い */
export type ChatCommandError = {
  code: 'not_connected' | 'write_failed' | 'send_not_allowed' | 'invalid_request' | 'busy';
  message: string;
};

/** 通話の制御（join / leave / update / kick）。並行に投げると順序が保証されないので、直列にする */
export const CALL_CONTROL_TYPES: ReadonlySet<string> = new Set(['call.join', 'call.leave', 'call.update', 'call.kick']);

export interface ChatTransport {
  /** 最初の接続が成功するまで返らない（失敗は reject。その場合セッションは作られていない）。失敗のあとに呼び直してよい */
  start(onItem: (item: ChatItem) => void): Promise<void>;
  /** 結果は必ず SendOutcome で返る（reject しない。書込前の失敗は notSent） */
  send(draft: MessageDraft): Promise<SendOutcome>;
  /** 編集・削除・リアクション。成功は書込んだこと（反映は後から event で届く）。失敗は ChatCommandError で reject */
  emit(event: ChatEmitEvent): Promise<void>;
  /** 切断中なら待たずに再接続する */
  reconnect(): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Rust のストリームのイベントのうち、client が購読者へ渡すもの（false は捨てる）。
 * ServerEvent に型を足すと、ここに書くまで型の検査が失敗する（書き忘れると、画面に届かない）
 */
const TO_SUBSCRIBERS: Record<ServerEvent['type'], boolean> = {
  // 接続直後の hello は Rust が `connected` の項目にして渡し、client がそこから hello を作る
  hello: false,
  // Rust の接続が送る ping への返事
  pong: false,
  error: true,
  'message.created': true,
  'message.updated': true,
  'message.deleted': true,
  'reaction.updated': true,
  'user.updated': true,
  notify: true,
  'read.updated': true,
  'session.updated': true,
  'session.presence': true,
  'session.event': true,
  'plugin.updated': true,
  'plugin.removed': true,
  'plugin.event': true,
  'files.changed': true,
  'prefs.updated': true,
  'call.state': true,
  'call.event': true,
  'call.kicked': true,
};

export const CHAT_EVENT_TYPES: ReadonlySet<string> = new Set(
  Object.entries(TO_SUBSCRIBERS).flatMap(([type, pass]) => (pass ? [type] : [])),
);

export type ChatSendEvent = Extract<ClientEvent, { type: 'message.send' }>;
