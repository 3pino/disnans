import { ui } from './stores/ui.svelte';
import { requestJump, unread } from './stores/unread.svelte';

// 未読はメインチャットだけ。

/** 未読がなければ一番下へ */
export function jumpToFirstUnread(): void {
  requestJump();
}

/** 未読がなければ false */
export function jumpToNextUnread(): boolean {
  if (unread.count === 0) return false;
  // モバイルではパネルがチャットを覆うので閉じる。デスクトップはチャットが横に見えているので閉じない
  ui.showMain();
  requestJump();
  return true;
}
