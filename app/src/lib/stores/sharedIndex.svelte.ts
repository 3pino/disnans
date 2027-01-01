import { SvelteSet } from 'svelte/reactivity';
import { DirIndex, affects, type DirState } from './dirIndex.svelte';
import type { SharedEntry } from '../protocol/SharedEntry';
import { sharedApi } from '../transport/shared';
import { HttpError } from '../transport/httpError';
import { baseName, parentOf } from '../sharedPath';
import { onServerChange } from '../config';

export { affects };
export type { DirState };

const ATTACHMENTS_DIR = 'attachments';

export type FileState =
  | { kind: 'loading' }
  | { kind: 'found'; entry: SharedEntry }
  | { kind: 'missing' }
  | { kind: 'error'; message: string };

/**
 * 共有フォルダの一覧の手元のキャッシュ。本文のファイルリンク（`attachments/<名前>` など）を、いま在るかと、どの項目かを引くために使う。
 */
export class SharedIndex extends DirIndex {
  /** 自分が上げて、まだ投稿されていない添付（小文字のパス）。一覧にはまだ無いので、見つからないとは出さず読み込み中にする */
  private unposted = new SvelteSet<string>();

  constructor() {
    super({
      list: (dir) => sharedApi.list(dir),
      isMissing: (e) => e instanceof HttpError && e.code === 'not_found',
    });
  }

  protected override loaded(dir: string, entries: Map<string, SharedEntry>): void {
    // 一覧に現れた投稿は、もう投稿前ではない
    if (dir === ATTACHMENTS_DIR) for (const p of [...this.unposted]) if (findCaseless(entries, baseName(p))) this.unposted.delete(p);
  }

  /**
   * 自分が上げた添付の、投稿前の印を付ける（on）か外す。投稿されて一覧に現れたら、自動で外れる。
   * 送ったあとに取り消して外すときは on を false にする
   */
  setUnposted(path: string, on: boolean): void {
    if (on) this.unposted.add(path.toLowerCase());
    else this.unposted.delete(path.toLowerCase());
  }

  /**
   * 「見つからない」と出た項目のフォルダを、読み直させる。files.changed を取りこぼしてキャッシュが古いままのとき（再接続の間・
   * デバイスが眠っていた間）の、最後の手当て。呼ぶ側が、項目ごとに 1 回だけにする（本当に無いものを読み続けない）
   */
  recheck(dir: string): void {
    this.invalidate(dir);
  }

  /** 一覧を読んでいなければ loading（ここでは読み始めない。ensure が要る） */
  file(path: string): FileState {
    const st = this.dirs.get(parentOf(path));
    if (!st || st.kind === 'loading') return { kind: 'loading' };
    if (st.kind === 'missing') return { kind: 'missing' };
    if (st.kind === 'error') return { kind: 'error', message: st.message };
    const name = baseName(path);
    // 一覧の項目は sharedApi が作った SharedEntry
    const entries = st.entries as Map<string, SharedEntry>;
    const entry = entries.get(name) ?? findCaseless(entries, name);
    if (entry) return { kind: 'found', entry };
    // 投稿前の自分の添付は、一覧にまだ無いのが普通（投稿の反映を待つ）
    return this.unposted.has(path.toLowerCase()) ? { kind: 'loading' } : { kind: 'missing' };
  }
}

/** 名前の大文字・小文字を区別せずに探す（添付の別名は区別しないため） */
function findCaseless(entries: Map<string, SharedEntry>, name: string): SharedEntry | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of entries) if (k.toLowerCase() === lower) return v;
  return undefined;
}

export const sharedIndex = new SharedIndex();
// 接続先が変わったら、旧サーバーの一覧を新サーバーのものとして見せない
onServerChange(() => sharedIndex.clear());
