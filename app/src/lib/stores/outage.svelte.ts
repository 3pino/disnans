// 接続が切れている間の表示。一瞬の切れは何も出さない。開いたときは画面の中央に「接続中」、原因は遅くとも 15 秒。
// 使っている途中で切れたときは、15 秒で通知を 1 回と、入力欄のアイコン。戻ったら、どちらも消す。
import type { PinohubServer } from '@3pino/app-kit-web/pinohub';
import { causeOf, causeText, WAITING, type Cause, type Facts, type Fix, type Probe } from '../connectionCause';

/** この時間までは、何も出さない */
export const SHOW_MS = 1_500;
/** この時間で、原因を出し、通知する */
export const LONG_MS = 15_000;
/** この時間つながっていたら、次の切断は別のものとして数える（また通知する） */
export const STEADY_MS = 30_000;
/** 切れている間に、原因を調べ直す間隔 */
export const RECHECK_MS = 5_000;
export const NOTICE_MS = 8_000;
/** 原因を出す前に、サーバーの返事を待つ時間（返事があれば、Pinohub などは原因ではない） */
export const ANSWER_MS = 2_000;
/** サーバーが応答した後、再接続を待つ時間（その間は「接続中」） */
export const TRY_MS = 10_000;

/** `brief` は切れた直後、`short` は「接続中」を出す段階、`long` は 15 秒を超えた */
export type Stage = 'brief' | 'short' | 'long';

export type OutageDeps = {
  /** いま接続しているか */
  up: () => boolean;
  /** 接続の変化を受け取る。返り値で解除 */
  subscribe: (fn: (up: boolean) => void) => () => void;
  /** 会話を受け取ったことがあるか（無ければ、通知せず、画面の中央に出す） */
  ready: () => boolean;
  /** 再接続を、すぐに試す */
  reconnect: () => void;
  /** Pinohub の返事 */
  server: () => PinohubServer | null;
  /** 原因を調べる（サーバーに尋ね、デバイスの状態を読む） */
  check: () => Promise<{ probe: Probe | null; facts: Facts }>;
  notify: (text: string, action: { label: string; run: () => void } | undefined) => number;
  dismiss: (id: number) => void;
  fix: (fix: Fix) => void;
  android: boolean;
};

export class Outage {
  /** 切れてからの段階。接続中は null */
  stage = $state<Stage | null>(null);
  private probe = $state.raw<Probe | null>(null);
  private facts = $state.raw<Facts>({ online: true, autoTime: true });
  private deps = $state.raw<OutageDeps | null>(null);
  /** サーバーが応答したので、再接続を待っている */
  private trying = $state(false);

  /** いま分かっている原因 */
  readonly cause: Cause = $derived(
    this.deps && !this.trying
      ? causeOf({ server: this.deps.server(), probe: this.probe, facts: this.facts, android: this.deps.android })
      : WAITING,
  );
  /** サーバーに 1 回尋ね終えたか、返事を待つ時間が過ぎた */
  private settled = $state(false);
  /** 画面に出す内容。確かと言えない原因は、15 秒までは「接続中」 */
  readonly shown: Cause = $derived(this.stage === 'long' || (this.cause.sure && this.settled) ? this.cause : WAITING);

  private timers: ReturnType<typeof setTimeout>[] = [];
  private again: ReturnType<typeof setTimeout> | undefined;
  private steady: ReturnType<typeof setTimeout> | undefined;
  private tryTimer: ReturnType<typeof setTimeout> | undefined;
  /** サーバーの応答が続いている間に、再接続を待ち始めたか */
  private tried = false;
  /** この切断で通知したか */
  private told = false;
  private notice: number | null = null;
  /** 接続が戻るたびに増やす（戻る前に尋ねた結果を捨てる） */
  private round = 0;
  private checking = false;

  /** 起動時に 1 回呼ぶ。返り値でやめる */
  start(deps: OutageDeps): () => void {
    this.deps = deps;
    const unsubscribe = deps.subscribe((up) => (up ? this.found() : this.lost()));
    const onVisibility = () => this.visibility();
    document.addEventListener('visibilitychange', onVisibility);
    if (!deps.up()) this.lost();
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', onVisibility);
      this.found();
      clearTimeout(this.steady);
      this.told = false;
      this.deps = null;
    };
  }

  /** 表示中の原因の操作をする */
  act(): void {
    const { fix } = this.shown;
    if (fix) this.deps?.fix(fix);
  }

  private lost(): void {
    clearTimeout(this.steady);
    if (this.stage !== null) return;
    this.stage = 'brief';
    this.count();
  }

  private found(): void {
    if (this.stage === null) return;
    this.round++;
    this.stage = null;
    this.probe = null;
    this.facts = { online: true, autoTime: true };
    this.settled = false;
    this.stopTimers();
    if (this.notice !== null) this.deps?.dismiss(this.notice);
    this.notice = null;
    this.steady = setTimeout(() => (this.told = false), STEADY_MS);
  }

  /** 切れている時間を、いまから数える（画面が隠れている間は数えない） */
  private count(): void {
    this.stopTimers();
    if (document.visibilityState === 'hidden') return;
    this.timers = [
      setTimeout(() => {
        this.stage = 'short';
        void this.check();
      }, SHOW_MS),
      setTimeout(() => (this.settled = true), SHOW_MS + ANSWER_MS),
      setTimeout(() => {
        this.stage = 'long';
        this.tell();
      }, LONG_MS),
    ];
  }

  private stopTimers(): void {
    this.timers.forEach(clearTimeout);
    this.timers = [];
    clearTimeout(this.again);
    this.endTry();
  }

  /**
   * サーバーが応答するのに未接続: 次の再試行を待たずに再接続する（調べ直すたびに試す）。最初の TRY_MS は「接続中」で、
   * それでもつながらなければ原因を出す
   */
  private retry(): void {
    if (!this.tried) {
      this.tried = true;
      this.trying = true;
      this.tryTimer = setTimeout(() => {
        this.trying = false;
        this.tell();
      }, TRY_MS);
    }
    this.deps?.reconnect();
  }

  private endTry(): void {
    clearTimeout(this.tryTimer);
    this.tried = false;
    this.trying = false;
  }

  private visibility(): void {
    if (document.visibilityState === 'hidden') {
      this.stopTimers();
      return;
    }
    if (this.stage === null) return;
    // 通知した後は、数え直さず、原因を調べ直すのみ
    if (this.stage === 'long') void this.check();
    else this.count();
  }

  private async check(): Promise<void> {
    const deps = this.deps;
    if (!deps || this.checking) return;
    clearTimeout(this.again);
    this.checking = true;
    const round = this.round;
    try {
      const found = await deps.check();
      if (round === this.round) {
        this.probe = found.probe;
        this.facts = found.facts;
        this.settled = true;
        if (found.probe?.kind === 'reachable') this.retry();
        else this.endTry();
        this.tell();
      }
    } catch {
      // 次の回に調べ直す
    } finally {
      this.checking = false;
      if (this.stage !== null && document.visibilityState !== 'hidden') this.again = setTimeout(() => void this.check(), RECHECK_MS);
    }
  }

  private tell(): void {
    const deps = this.deps;
    if (!deps || this.stage !== 'long' || this.told || !deps.ready()) return;
    const { view, fix } = this.cause;
    // 待てば直るものは、通知しない
    if (view.busy) return;
    this.told = true;
    this.notice = deps.notify(causeText(view), fix && view.action ? { label: view.action, run: () => deps.fix(fix) } : undefined);
  }
}

export const outage = new Outage();
