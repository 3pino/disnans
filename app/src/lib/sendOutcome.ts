// 送信結果の表示文言と判定。文言の変更は見た目の変更なので、利用者の確認を取ってから変える。
// 文言はこの1か所にまとめる。

import type { ChatCommandError } from './transport/chat';

export const SEND_TEXT = {
  /** 送れなかった（再送できる） */
  failed: '送信できませんでした',
  retry: '再送',
  discard: '取り消す',
  /** 「取り消す」を押したが、届いていた */
  wasSent: '送信されていました',
  /** 「取り消す」を押したが、サーバーに確認できない */
  discardFailed: '取り消せませんでした',
  /** 投稿されたか分からない（重複を判定しないサーバーだけ。再送しない） */
  unknown: '送信できたか確認できません',
  dismissUnknown: '確認して閉じる',
  /** The message of a result the bridge could not report (not shown) */
  reasonBridge: '送信の結果を受け取れませんでした',
  /** plugin などの生の送信が失敗したときの error の code */
  codeUnknown: 'send_unknown',
  codeNotSent: 'send_not_sent',
} as const;

/**
 * サーバーが、同じ client_id の送信を「投稿されていない」と保証して返すコード。
 * crates/client-core/src/ws.rs の REJECTED_CODES と同じ一覧（変えるときは両方）。
 * 他のコードは、サーバーが投稿後に返すことがありうるので「結果不明」として扱う。
 */
export const REJECTED_SEND_CODES: readonly string[] = [
  'empty_message',
  'body_too_long',
  'nested_thread',
  'thread_not_found',
  'reply_not_found',
  'reply_other_place',
  'invalid_attachment',
  'invalid_link',
];

export function isRejectedSendCode(code: string): boolean {
  return REJECTED_SEND_CODES.includes(code);
}

/** The toast when a call, plugin or session write (or one a plugin made itself) fails */
export const EMIT_TEXT = {
  failed: '送信できませんでした',
  notAllowed: 'この操作はここからは実行できません',
} as const;

/** 診断用: chat_emit の失敗の種別と code（console に出す。利用者には出さない） */
export function describeEmitError(e: unknown): string {
  if (e && typeof e === 'object') {
    const b = e as Partial<ChatCommandError>;
    return `kind=${b.code ?? 'unknown'} message=${String(b.message ?? '')}`;
  }
  return `kind=unknown message=${String(e)}`;
}

/**
 * chat_emit の失敗を toast の文にする。null は何も出さない: 書込んだかどうか分からない失敗（write_failed・未知の形と code）
 */
export function emitFailureText(e: unknown): string | null {
  const code = e && typeof e === 'object' ? (e as Partial<ChatCommandError>).code : undefined;
  switch (code) {
    case 'not_connected':
    case 'invalid_request':
    case 'busy':
      return EMIT_TEXT.failed;
    case 'send_not_allowed':
      return EMIT_TEXT.notAllowed;
    default:
      return null;
  }
}
