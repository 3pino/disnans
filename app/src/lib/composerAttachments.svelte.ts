// 入力欄の添付（アップロード中・できた・失敗）。選んだらすぐ上げ、できたら本文に `![[attachments/名前]]` を入れる。
// 添付は本文のリンクで決まる。送信には、本文に残った添付の ID も付ける（サーバーは、無くなった添付があれば投稿しない）。
// 未投稿の添付を消す（DELETE /api/files/{id}。投稿前のものだけ消せる）のは、次のとき:
// - 取り消した（×）: すぐ。
// - 本文から埋め込みを消した: すぐには消さない。ORPHAN_GRACE_MS のあいだに本文へ戻ったら（Ctrl+Z など）残す。
//   戻らなければ、その時刻に消す。送信・入力欄を空にする・画面を閉じる/切り替えるときは、待たずに消す。
// 送ったもの（埋め込みが本文に残っていたもの）は一覧から外すだけ（投稿されたので消さない）。
// 接続先・利用者が変わったら、一覧を捨てる（消さない: 消す先の接続が変わっているため）。
// 入力欄・通信・画像の読み込みは依存として渡す（テストで差し替える）。

/** 本文から消された埋め込みを、未投稿の添付として消すまでの猶予（ミリ秒）。Ctrl+Z などで戻せる時間 */
export const ORPHAN_GRACE_MS = 60_000;

/** An upload that cannot reach the server is tried again this often, for this long after the first failure */
export const UPLOAD_RETRY_MS = 5_000;
export const UPLOAD_DEADLINE_MS = 60_000;
const UNREACHABLE = '送信できません';

import type { Attachment } from './protocol/Attachment';
import type { CropRect, ImageInfo } from './imageCrop';
import { isConnectionFailure } from './connection';
import { HttpError } from './transport/httpError';
import { attachmentNameProblem, embedFor } from './composerAttach';
import type { StashedFile } from './updateRestart/handoff.svelte';
import type { FileStash } from './updateRestart/stash';
import { waitUntil } from './updateRestart/wait';

/** 添付の 1 つ */
export type StagedItem = {
  key: number;
  file: File;
  /** Names what is uploaded across tries, so that the server stores it once (a new crop is a new upload) */
  uploadId: string;
  preview: string | null;
  /** 寸法など（画像のときだけ。読めなければ null） */
  info: ImageInfo | null;
  /** 送る前に切り抜く範囲（null は全体） */
  crop: CropRect | null;
  status: 'uploading' | 'ready' | 'failed';
  /** アップロードの進み（0〜1） */
  progress: number;
  /** できた添付（ready のとき） */
  attachment: Attachment | null;
  /** 本文に入れた埋め込み（ready のとき。入れ替え・取り消しの途中は null） */
  embed: string | null;
  error: string | null;
  /** Where its file is written for an update (dropped once attached or removed) */
  stashed: string | null;
};

export type UploadHandle = { promise: Promise<Attachment>; abort: () => void };

export type AttachDeps = {
  /** 送る前の加工（切り抜き）。crop が null なら元のまま */
  prepare: (file: File, crop: CropRect | null) => Promise<File>;
  /** アップロード（進みと中止つき） */
  upload: (file: File, onProgress: (ratio: number) => void, uploadId: string) => UploadHandle;
  /** The server stores an upload once however often it arrives: one whose answer was lost can be sent again */
  repeatable?: () => boolean;
  /** 投稿前の添付を取り消す（DELETE）。失敗は黙って進める（呼ぶ側で記録する） */
  discard: (att: Attachment) => Promise<void>;
  /** 自分が上げた投稿前の添付の印（本文の表示に使う）。on が false で外す */
  mark: (att: Attachment, on: boolean) => void;
  /** キャレットの位置に埋め込みを入れる。入力欄が無ければ false */
  insert: (embed: string) => boolean;
  /** 本文の中の埋め込みを置き換える。見つからなければ false */
  replace: (from: string, to: string) => boolean;
  /** 本文の中の埋め込みを外す */
  unembed: (embed: string) => void;
  /** 画像の寸法（読めなければ null） */
  readInfo: (file: File) => Promise<ImageInfo | null>;
  /** 一覧用の見本（画像のみ）。破棄は revoke */
  preview: (file: File) => string | null;
  revoke: (url: string) => void;
  toast: (text: string) => void;
  /** Where files that are not attached yet are written, for an update to carry them */
  stash?: Pick<FileStash, 'put' | 'delete' | 'claim'>;
  /** 猶予の計時（省略時は setTimeout）。テストで進める */
  timers?: { set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
};

export class ComposerAttachments {
  items = $state<StagedItem[]>([]);
  private seq = 0;
  /** 接続先・利用者の世代。変わったあとに終わった通信は、結果を入れない */
  private gen = 0;
  private aborts = new Map<number, () => void>();
  /** The upload of an item that counts; a newer one, or `suspend`, leaves the older without effect */
  private attempts = new Map<number, number>();
  /** The items whose file is being written */
  private writing = new Set<number>();
  /** The uploads that could not reach the server: when they are given up, and the next try */
  private waits = new Map<number, { deadline: unknown; again: unknown; expired: boolean }>();
  /** 本文から消された埋め込みの、消す時刻までのタイマー（キーは項目） */
  private orphans = new Map<number, unknown>();
  private timers: NonNullable<AttachDeps['timers']>;
  /** いまの本文（最後に通知されたもの） */
  private body = '';

  constructor(private deps: AttachDeps) {
    this.timers = deps.timers ?? {
      set: (fn, ms) => setTimeout(fn, ms),
      clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    };
  }

  /** アップロードの途中がある（終わるまで送らない） */
  get uploading(): boolean {
    return this.items.some((s) => s.status === 'uploading');
  }

  find(key: number): StagedItem | undefined {
    return this.items.find((x) => x.key === key);
  }

  /** 添付に加える。すぐアップロードする。`copies` are where files restored after an update are written already */
  add(files: File[], copies: readonly string[] = []): void {
    for (const [index, file] of files.entries()) {
      // 名前が使えないものは上げずに、理由を出す（サーバーも同じ規則で断る）
      const problem = attachmentNameProblem(file.name);
      if (problem) {
        this.deps.toast(problem);
        continue;
      }
      const key = ++this.seq;
      this.items.push({
        key,
        file,
        uploadId: crypto.randomUUID(),
        preview: this.deps.preview(file),
        info: null,
        crop: null,
        status: 'uploading',
        progress: 0,
        attachment: null,
        embed: null,
        error: null,
        stashed: copies[index] ?? null,
      });
      if (copies[index]) this.deps.stash?.claim(copies[index]);
      else this.writeCopy(key);
      void this.deps.readInfo(file).then((info) => {
        const s = this.find(key);
        if (s) s.info = info;
      });
      this.start(key);
    }
  }

  /** 失敗したものを、もう一度上げる */
  retry(key: number): void {
    if (this.find(key)?.status !== 'failed') return;
    this.settleWait(key);
    this.start(key);
  }

  /**
   * Before the app quits for an update: gives the uploads `waitMs` to finish, and the files that have no attachment
   * yet (only their File holds them) `writeMs` to be written, then stops their uploads, so that none is attached after
   * this. Throws, and stops nothing, when one of them is not written: quitting would lose it
   */
  async putAside(waitMs: number, writeMs: number): Promise<StashedFile[]> {
    await waitUntil(() => !this.uploading, waitMs);
    const unattached = () => this.items.filter((x) => !x.attachment);
    // One that could not be written is tried once more
    for (const s of unattached()) this.writeCopy(s.key);
    await waitUntil(() => unattached().every((s) => !this.writing.has(s.key)), writeMs);
    const files = this.written();
    for (const s of unattached()) this.suspend(s.key);
    return files;
  }

  /** The files that have no attachment yet, as written for an update. Throws when one of them is not written */
  written(): StashedFile[] {
    const rest = this.items.filter((x) => !x.attachment);
    if (rest.some((s) => s.stashed === null)) {
      // The log of an update that is called off names the kind of the error only
      throw Object.assign(new Error('a file that is not attached yet is not put aside'), { name: 'FileNotPutAside' });
    }
    return rest.map((s) => ({ id: s.stashed!, name: s.file.name, type: s.file.type, lastModified: s.file.lastModified }));
  }

  private writeCopy(key: number): void {
    const s = this.find(key);
    const stash = this.deps.stash;
    if (!s || !stash || s.stashed !== null || this.writing.has(key)) return;
    this.writing.add(key);
    void stash.put(s.file).then((id) => {
      this.writing.delete(key);
      if (id === null) return;
      const now = this.find(key);
      // Attached or removed while it was written
      if (!now || now.attachment) void stash.delete(id);
      else now.stashed = id;
    });
  }

  /** Stops the uploads in progress of new files; they can be retried */
  interrupt(): void {
    for (const s of this.items) if (s.status === 'uploading' && !s.attachment) this.suspend(s.key);
  }

  private suspend(key: number): void {
    const s = this.find(key);
    if (!s || s.status !== 'uploading') return;
    this.attempts.set(key, (this.attempts.get(key) ?? 0) + 1);
    this.abort(s);
    s.status = 'failed';
    s.error = '中断';
  }

  private dropCopy(s: StagedItem): void {
    if (s.stashed === null) return;
    void this.deps.stash?.delete(s.stashed);
    s.stashed = null;
  }

  /** 取り消す（×）。アップロード中なら中止し、本文の埋め込みを外し、できた添付はすぐ消す（投稿前だけ消せる） */
  cancel(key: number): void {
    const s = this.find(key);
    if (!s) return;
    this.abort(s);
    const embed = s.embed;
    // 先に外す（入力欄の更新で sync が呼ばれても、この項目は対象外になる）
    s.embed = null;
    if (embed) this.deps.unembed(embed);
    this.purge(s);
  }

  /**
   * 入力欄の本文が変わったとき。埋め込みが本文に無くなった添付は、猶予のあとで消す（戻ればそのまま残す）。
   * 入れ替え中・アップロード中のものは対象外
   */
  sync(body: string): void {
    this.body = body;
    for (const s of this.items) {
      if (s.status !== 'ready' || !s.embed) continue;
      if (body.includes(s.embed)) {
        this.clearOrphan(s.key);
      } else if (!this.orphans.has(s.key)) {
        this.orphans.set(
          s.key,
          this.timers.set(() => {
            this.orphans.delete(s.key);
            const c = this.find(s.key);
            if (c && c.status === 'ready' && c.embed && !this.body.includes(c.embed)) this.purge(c);
          }, ORPHAN_GRACE_MS),
        );
      }
    }
  }

  /**
   * 本文を空にした（送らずに消した: 下書きの破棄）。本文に無い添付は、待たずに消す。
   * 送信・画面を閉じるときも、同じく本文に無いものを消す
   */
  dropUnsent(body: string): void {
    this.body = body;
    for (const s of [...this.items]) {
      if (s.status === 'ready' && s.embed && !body.includes(s.embed)) this.purge(s);
    }
  }

  /** 切り抜きを決めた。送る前のものなら、上げ直して埋め込みを入れ替える */
  recrop(key: number, crop: CropRect | null): void {
    const s = this.find(key);
    if (!s) return;
    const prev = s.crop;
    s.crop = crop;
    s.uploadId = crypto.randomUUID();
    if (s.status === 'ready' && s.attachment && s.embed) {
      this.start(key, { embed: s.embed, attachment: s.attachment, crop: prev });
    }
  }

  /** The attachments whose embed is in `body`, to be sent with it */
  attachedIn(body: string): string[] {
    return this.items.flatMap((s) => (s.status === 'ready' && s.attachment && s.embed && body.includes(s.embed) ? [s.attachment.id] : []));
  }

  /**
   * 送ったあと: 埋め込みが送った本文に残っているものは、一覧から外す（投稿されたので消さない）。
   * 残っていないもの（失敗・途中）は、そのまま残す
   */
  settle(body: string): void {
    this.body = body;
    for (const s of [...this.items]) {
      if (s.status !== 'ready' || !s.embed) continue;
      if (body.includes(s.embed)) {
        // 送られた（投稿されたので消さない）: 一覧から外すだけ
        this.clearOrphan(s.key);
        if (s.preview) this.deps.revoke(s.preview);
        this.items = this.items.filter((x) => x.key !== s.key);
      } else {
        // 本文から消されていた（送らない）: 待たずに消す
        this.purge(s);
      }
    }
  }

  /**
   * 接続先・利用者が変わった: 一覧を捨てる。途中の通信は中止し、終わったものは入れない。
   * 消す（DELETE）はしない（消す先の接続が変わっているため。古いものは掃除で消える）
   */
  forget(): void {
    this.gen++;
    for (const s of this.items) {
      this.abort(s);
      this.clearOrphan(s.key);
      this.dropCopy(s);
      if (s.preview) this.deps.revoke(s.preview);
    }
    this.items = [];
    this.body = '';
  }

  /**
   * 画面を閉じる: 途中のアップロードは中止する。本文に無い添付は消す（残っている埋め込みは下書きに残るので消さない）。
   * 猶予のタイマーも止める
   */
  dispose(): void {
    for (const s of this.items) this.abort(s);
    this.dropUnsent(this.body);
    for (const key of [...this.orphans.keys()]) this.clearOrphan(key);
  }

  /** 項目を一覧から外し、未投稿の添付なら消す（DELETE）。消せなくても、24 時間後には掃除で消える */
  private purge(s: StagedItem): void {
    this.clearOrphan(s.key);
    this.abort(s);
    this.dropCopy(s);
    if (s.attachment) {
      this.deps.mark(s.attachment, false);
      void this.deps.discard(s.attachment);
    }
    if (s.preview) this.deps.revoke(s.preview);
    this.items = this.items.filter((x) => x.key !== s.key);
  }

  private clearOrphan(key: number): void {
    const t = this.orphans.get(key);
    if (t !== undefined) this.timers.clear(t);
    this.orphans.delete(key);
  }

  private settleWait(key: number): void {
    const w = this.waits.get(key);
    if (!w) return;
    this.timers.clear(w.deadline);
    if (w.again !== null) this.timers.clear(w.again);
    this.waits.delete(key);
  }

  /** A new file could not reach the server: it stays "uploading" and is tried again. False: given up */
  private tryLater(key: number): boolean {
    let w = this.waits.get(key);
    if (!w) {
      w = { deadline: this.timers.set(() => this.expire(key), UPLOAD_DEADLINE_MS), again: null, expired: false };
      this.waits.set(key, w);
    }
    if (w.expired) return false;
    const wait = w;
    wait.again = this.timers.set(() => {
      wait.again = null;
      this.start(key);
    }, UPLOAD_RETRY_MS);
    return true;
  }

  private expire(key: number): void {
    const w = this.waits.get(key);
    const s = this.find(key);
    if (!w || !s) return;
    w.expired = true;
    // One that is getting through is left to finish
    if (w.again === null && s.progress > 0) return;
    this.suspend(key);
    s.error = UNREACHABLE;
  }

  private abort(s: StagedItem): void {
    this.settleWait(s.key);
    this.aborts.get(s.key)?.();
    this.aborts.delete(s.key);
  }

  /** アップロードを始める（できたら本文に埋め込む）。replacing があれば、その埋め込みを新しいものに入れ替える */
  private start(key: number, replacing?: { embed: string; attachment: Attachment; crop: CropRect | null }): void {
    const first = this.find(key);
    if (!first) return;
    const g = this.gen;
    const attempt = (this.attempts.get(key) ?? 0) + 1;
    this.attempts.set(key, attempt);
    const stale = () => this.attempts.get(key) !== attempt;
    first.status = 'uploading';
    first.progress = 0;
    first.error = null;
    const uploadId = first.uploadId;
    void (async () => {
      try {
        const file = await this.deps.prepare(first.file, first.crop);
        if (g !== this.gen || !this.find(key) || stale()) return; // 取り消された・接続先が変わった
        // 切り抜いたものは、一覧の見本も切り抜いたものにする（前の見本は捨てる）
        if (file !== first.file) {
          const c = this.find(key);
          if (c) {
            if (c.preview) this.deps.revoke(c.preview);
            c.preview = this.deps.preview(file);
          }
        }
        const h = this.deps.upload(
          file,
          (r) => {
            const c = this.find(key);
            if (c) c.progress = r;
          },
          uploadId,
        );
        this.aborts.set(key, h.abort);
        const att = await h.promise;
        if (g !== this.gen) return; // 接続先が変わったあとにできたもの（入れない）
        if (stale()) {
          // A newer try of the same upload gets this very attachment from the server: it is not to be removed
          const now = this.find(key);
          if (now?.uploadId !== uploadId || now.status === 'failed') void this.deps.discard(att);
          return;
        }
        this.aborts.delete(key);
        this.settleWait(key);
        const done = this.find(key);
        if (!done) {
          // 取り消したあとにできたものは、本文に入らないので取り消す
          void this.deps.discard(att);
          return;
        }
        const embed = embedFor(att.file_name);
        // 入れ替え・挿入の途中は、sync の対象にしない
        done.embed = null;
        let placed = false;
        if (replacing) placed = this.deps.replace(replacing.embed, embed);
        else placed = this.deps.insert(embed);
        if (!placed) {
          if (replacing) {
            // 切り抜きの入れ替えができなかった: 前の画像・前の切り抜きに戻し、そう伝える（黙って元のままにしない）
            done.embed = replacing.embed;
            done.attachment = replacing.attachment;
            done.crop = replacing.crop;
            done.status = 'ready';
            done.progress = 1;
            this.deps.toast('切り抜いた画像を本文に入れられませんでした。前の画像のままです');
          } else {
            // 入力欄が無い、または切り抜きの途中で埋め込みを消された。新しいものは入れずに取り消す
            this.cancel(key);
          }
          void this.deps.discard(att);
          return;
        }
        done.attachment = att;
        done.embed = embed;
        done.status = 'ready';
        done.progress = 1;
        this.dropCopy(done);
        this.deps.mark(att, true);
        if (replacing) {
          this.deps.mark(replacing.attachment, false);
          void this.deps.discard(replacing.attachment);
        }
      } catch (e) {
        if (g !== this.gen || stale()) return;
        this.aborts.delete(key);
        const c = this.find(key);
        if (!c) return; // 取り消したときの中止は、失敗として扱わない
        // Cut after it began, or the answer lost: it may be stored already
        const unanswered = e instanceof HttpError && (e.code === 'unknown_outcome' || (e.status >= 200 && e.status < 300));
        const unreachable = unanswered ? !!this.deps.repeatable?.() : isConnectionFailure(e);
        const message = e instanceof Error ? e.message : String(e);
        if (replacing) {
          // 切り抜きのやり直しが失敗したら、前のもの（本文の埋め込み）と前の切り抜きに戻す
          c.status = 'ready';
          c.crop = replacing.crop;
          console.warn(`[attach] could not upload the cropped image: ${message}`);
          this.deps.toast('切り抜いた画像を送信できませんでした');
        } else {
          if (unreachable && this.tryLater(key)) return;
          this.settleWait(key);
          c.status = 'failed';
          c.error = unreachable || unanswered ? UNREACHABLE : message;
        }
      }
    })();
  }
}
