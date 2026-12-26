// Pinohub のサーバーが変わったら、失われるものを保存して読み込み直す。保存できない間（アップロード中など）は、待って繰り返す
import { AppError } from './errors';
import { errorForLog } from './logSafe';

export const RETRY_MS = 5_000;
export const NOTICE_MS = 60_000;

export type ServerMoveDeps = {
  /** Pinohub が持つ、いまのアドレス */
  latest: () => string | null;
  /** 読み込み直すと失われるものを保存する。保存できなければ失敗する。返り値は、読み込み直す直前に呼ぶ */
  keep: () => Promise<() => void>;
  /** 新しいアドレスにして読み込み直す。`commit` は `keep` の返り値 */
  restart: (url: string, commit: () => void) => void;
  notify: (text: string, retry: () => void) => number;
  dismiss: (id: number) => void;
};

export class ServerMove {
  private target: string | null = null;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private notice: number | null = null;

  constructor(private readonly deps: ServerMoveDeps) {}

  /** `url` は、使っているアドレスとは別のアドレス */
  to(url: string): void {
    if (this.target !== url) this.clearNotice();
    this.target = url;
    void this.run();
  }

  private async run(): Promise<void> {
    clearTimeout(this.timer);
    const url = this.target;
    if (url === null || this.running) return;
    // Pinohub のアドレスが元に戻った、またはサーバーが未設定になった
    if (this.deps.latest() !== url) {
      this.target = null;
      this.clearNotice();
      return;
    }
    this.running = true;
    try {
      const commit = await this.deps.keep();
      if (this.deps.latest() === url) this.deps.restart(url, commit);
    } catch (error) {
      console.warn('could not move to the new server yet', errorForLog(error));
      if (this.notice === null) {
        const reason = error instanceof AppError ? error.message : '保存できません';
        this.notice = this.deps.notify(`サーバーを切り替えられません: ${reason}`, () => {
          // 押した通知は消えるので、また失敗したら出し直す
          this.notice = null;
          void this.run();
        });
      }
      this.timer = setTimeout(() => void this.run(), RETRY_MS);
    } finally {
      this.running = false;
    }
    if (this.target !== url) void this.run();
  }

  private clearNotice(): void {
    if (this.notice !== null) this.deps.dismiss(this.notice);
    this.notice = null;
  }
}
