/**
 * 映像を見ているかの合図（screen.watch `{ on }`）。純粋な部分。
 * 受け手は、だれかが共有している間、3 秒ごとに送る（変わったらすぐ）。
 * 送信側は、他の参加者の全員が「見ていない」と伝えている間だけ、画像を止める。
 * 合図の無い相手（古い版・入った直後・つなぎ直した直後）と、合図の途切れた相手は、見ているとみなす。
 * Android のネイティブ（ScreenWatch.kt）も同じ規則と同じ時間。
 * The signal also carries the video codecs the viewer can decode (watch `codecs`)
 */
import type { VideoCodec } from './video';


/** 見ている・見ていないを送る間隔（ミリ秒） */
export const WATCH_SEND_MS = 3000;
/** 変わった合図は、取りこぼしに備えて、この時間の後にもう一度送る */
export const WATCH_REPEAT_MS = 1000;
/** 最後に「見ている」を受けてから、送りを止めるまでの時間 */
export const WATCH_GRACE_MS = 10_000;
/** これより長く合図の無い相手は、見ているとみなす */
export const WATCH_STALE_MS = 10_000;
/** 見直しは 1 秒ごとなので、この分は早くても送る（3 秒ごとが 4 秒ごとにならないように） */
const TICK_SLACK_MS = 500;

export type AudienceState = {
  /** だれかが見ているかもしれない（映像を送る） */
  wanted: boolean;
  /** 相手の全員が screen.watch を送る版（静止中の再送を減らせる） */
  supported: boolean;
};

type Viewer = { on: boolean; at: number; watchedAt: number | null; codecs: readonly VideoCodec[] };

/** 送信側が覚える、相手（通話の peer）ごとの合図 */
export class Audience {
  #viewers = new Map<string, Viewer>();

  /** 合図を記録する。その相手が見始めた（前は見ていない・合図が無い・途切れていた）なら true */
  note(peer: string, on: boolean, now: number, codecs: readonly VideoCodec[] = []): boolean {
    const before = this.#viewers.get(peer);
    // 見るのをやめた時刻も「見ていた」に数える
    this.#viewers.set(peer, { on, at: now, watchedAt: on || before?.on ? now : (before?.watchedAt ?? null), codecs });
    return on && (!before || !before.on || now - before.at > WATCH_STALE_MS);
  }

  /** いなくなった相手を忘れる */
  retain(peers: Iterable<string>): void {
    const here = new Set(peers);
    for (const peer of this.#viewers.keys()) if (!here.has(peer)) this.#viewers.delete(peer);
  }

  /** 全員を「合図が無い」に戻す */
  reset(): void {
    this.#viewers.clear();
  }

  /**
   * The video codec every one of `peers` can decode, out of `mine` in order of preference. Null if any of them
   * has not said it can (an older version, or no signal yet) — then images are sent
   */
  videoCodec(peers: readonly string[], mine: readonly VideoCodec[]): VideoCodec | null {
    if (peers.length === 0) return null;
    return mine.find((codec) => peers.every((peer) => this.#viewers.get(peer)?.codecs.includes(codec))) ?? null;
  }

  /** peers は自分以外の参加者 */
  state(peers: readonly string[], now: number): AudienceState {
    let wanted = false;
    let supported = peers.length > 0;
    for (const peer of peers) {
      const v = this.#viewers.get(peer);
      if (!v) {
        supported = false;
        wanted = true;
      } else if (v.on || now - v.at > WATCH_STALE_MS || (v.watchedAt !== null && now - v.watchedAt < WATCH_GRACE_MS)) {
        wanted = true;
      }
    }
    return { wanted, supported };
  }
}

/** 受け手の合図を、いつ送るか */
export class WatchSignal {
  #sent: { on: boolean; codecs: string; at: number; repeat: boolean } | null = null;

  /** いま on を送るなら true（送ったことにする）。A change of the codecs is sent right away too */
  due(on: boolean, now: number, codecs = ''): boolean {
    const s = this.#sent;
    if (!s || s.on !== on || s.codecs !== codecs) {
      this.#sent = { on, codecs, at: now, repeat: true };
      return true;
    }
    const since = now - s.at;
    if (since < WATCH_SEND_MS - TICK_SLACK_MS && !(s.repeat && since >= WATCH_REPEAT_MS)) return false;
    this.#sent = { on, codecs, at: now, repeat: false };
    return true;
  }

  /** 次はすぐ送る（新しい共有者が現れた・つなぎ直した） */
  reset(): void {
    this.#sent = null;
  }
}
