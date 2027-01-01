/** 送信ボタンを上へスワイプして「通知なしで送信」にする判定 */

/** px */
export const SILENT_SWIPE_PX = 40;
/** px */
export const SILENT_SWIPE_MAX_PX = 56;

export function swipeUpLift(startY: number, y: number): number {
  return Math.max(0, startY - y);
}

export function isSilentSwipe(lift: number): boolean {
  return lift >= SILENT_SWIPE_PX;
}

export function sendButtonLift(lift: number): number {
  return Math.min(Math.max(0, lift), SILENT_SWIPE_MAX_PX);
}
