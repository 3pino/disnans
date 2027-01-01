// 本文のファイルリンク（`[別名](attachments/名前)`・`![…](パス)`）と、添付の表示・操作の仕様。見た目は部品（components）が持つ。

import type { Message } from './protocol/Message';
import type { SharedEntry } from './protocol/SharedEntry';
import { fileUrl, sharedFileUrl } from './config';
import { errorText } from './errors';
import { baseName } from './sharedPath';
import type { FileState } from './stores/sharedIndex.svelte';

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif)$/i;
/** その場で再生する形式。WebView で再生できない形式（AVI・WMV など）は入れず、押すと保存のままにする */
const VIDEO_EXT = /\.(mp4|m4v|webm|mov|mkv|ogv)$/i;
const VIDEO_MIME = /^video\/(mp4|x-m4v|webm|quicktime|x-matroska|matroska|ogg)$/i;

/**
 * 画像か。mime が画像ならそれで決める。mime が無い・汎用（application/octet-stream）のときは拡張子で見る。
 * 送信側が種類を付けられなかった添付（古い行や、サーバーの既定の値）は拡張子で見る。新しい添付はサーバーが拡張子から種類を決める
 */
export function isImage(name: string, mime?: string | null): boolean {
  if (mime && mime !== 'application/octet-stream') return mime.startsWith('image/');
  return IMAGE_EXT.test(name);
}

/** その場で再生する動画か（mime が無い・汎用のときは拡張子で見る） */
export function isVideo(name: string, mime?: string | null): boolean {
  if (mime && mime !== 'application/octet-stream') return VIDEO_MIME.test(mime);
  return VIDEO_EXT.test(name);
}

/** 添付の動画の、サムネイルを作り直さないための名前。上書きされた動画は、大きさで見分ける */
export function attachmentThumbKey(id: string, size: number): string {
  return `file:${id}:${size}`;
}

/** PDF か（mime が無い・汎用のときは拡張子で見る） */
export function isPdf(name: string, mime?: string | null): boolean {
  if (mime && mime !== 'application/octet-stream') return mime === 'application/pdf';
  return /\.pdf$/i.test(name);
}

/** 削除された添付の名前（消される直前の別名）。本文のリンクが指すものを「削除されたファイル」と見分けるため */
export function deletedAttachmentNames(messages: readonly Message[]): Set<string> {
  const out = new Set<string>();
  for (const m of messages) {
    for (const a of m.attachments) if (a.deleted) out.add(a.file_name.toLowerCase());
  }
  return out;
}

export type FileLinkView =
  /** 確認中（一覧を読んでいる） */
  | { kind: 'pending'; text: string }
  /** 見つからない（消えた・名前が違う） */
  | { kind: 'missing'; text: string }
  /** 一覧を読めなかった（一時的。読み直せば開ける） */
  | { kind: 'unreadable'; text: string }
  /** 削除された添付（名前は出すが開けない） */
  | { kind: 'deleted'; name: string }
  /** フォルダ（リンクにはしない） */
  | { kind: 'folder'; name: string; text: string }
  /** リンク（クリックで開く／保存する） */
  | { kind: 'link'; href: string; name: string; text: string }
  /** 画像のリンク（クリックで拡大表示） */
  | { kind: 'image'; src: string; alt: string; text: string }
  /** 埋め込みの画像 */
  | { kind: 'embedImage'; src: string; alt: string }
  /** 動画のリンク（クリックで拡大表示して再生）。name はプレイヤーと保存に使うファイル名 */
  | { kind: 'video'; src: string; name: string; text: string }
  /** 埋め込みの動画（サムネイル。クリックで拡大表示して再生）。href はドラッグに使う共有フォルダの URL */
  | { kind: 'embedVideo'; src: string; href: string; name: string; size: number; thumbKey: string }
  /** 埋め込みのファイル（カード） */
  | { kind: 'embedFile'; href: string; name: string; size: number };

/** 本文のリンクの先の、共有フォルダのパス。`/` を含まない名前は添付（`attachments/名前`）。サーバーの `[[名前]]` の仕様と同じ */
export function linkPath(path: string): string {
  return path.includes('/') ? path : `attachments/${path}`;
}

/**
 * ファイルリンク 1 つの表示の仕様。
 * - 見つかった項目は、画像か・動画か・フォルダか・埋め込みかで分ける。画像と動画は添付の ID があれば、その URL を使う
 * - 見つからず、同じ名前の削除された添付があれば「削除されたファイル」（一覧に今あるものが優先）
 */
export function fileLinkView(
  link: { path: string; alias: string | null; embed: boolean },
  state: FileState,
  deleted: ReadonlySet<string>,
): FileLinkView {
  const name = baseName(link.path);
  const text = link.alias ?? name;
  if (state.kind === 'loading') return { kind: 'pending', text };
  if (state.kind === 'error') return { kind: 'unreadable', text };
  if (state.kind !== 'found') {
    const wasDeleted = link.path.startsWith('attachments/') && deleted.has(name.toLowerCase());
    return wasDeleted ? { kind: 'deleted', name } : { kind: 'missing', text };
  }
  const entry: SharedEntry = state.entry;
  if (entry.kind === 'dir') return { kind: 'folder', name: entry.name, text };
  const href = sharedFileUrl(link.path, entry);
  const img = isImage(entry.name, entry.mime);
  const video = !img && isVideo(entry.name, entry.mime);
  // 画像と動画は添付の ID があれば、その URL（同じ添付の表示と揃う）。なければ共有フォルダのパス
  const src = (img || video) && entry.file_id ? fileUrl(entry.file_id, entry.size) : href;
  if (!link.embed) {
    if (img) return { kind: 'image', src, alt: text, text };
    if (video) return { kind: 'video', src, name: entry.name, text };
    return { kind: 'link', href, name: entry.name, text };
  }
  if (img) return { kind: 'embedImage', src, alt: entry.name };
  if (video) {
    // 添付の ID が無いファイルは書き換わるので、更新時刻も名前に入れる
    const thumbKey = entry.file_id ? attachmentThumbKey(entry.file_id, entry.size) : `shared:${link.path}:${entry.size}:${entry.modified}`;
    return { kind: 'embedVideo', src, href, name: entry.name, size: entry.size, thumbKey };
  }
  return { kind: 'embedFile', href, name: entry.name, size: entry.size };
}

/** 添付の名前の変更で、名前に使えない文字（本文のリンクの書き方と衝突する、区切り、改行）。空も使えない。null なら使える */
export function attachmentNameError(name: string): string | null {
  const t = name.trim();
  if (t === '') return '名前を入力してください';
  if (/[/\\[\]|\r\n]/.test(t)) return '名前に / \\ [ ] | と改行は使用できません';
  return null;
}

/** 添付の操作（名前の変更・削除）の失敗の文。サーバーの code があれば、その文言（なければサーバーの文） */
export function attachmentActionText(e: unknown): string {
  const code = e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '';
  const message = e instanceof Error ? e.message : String(e);
  return errorText(code, message);
}

/** 本文の中の添付のリンク（`attachments/` のもの。`[[attachments/名前|別名]]`・`![別名](attachments/名前)` など） */
export type AttachmentRef = { start: number; end: number; name: string; alias: string | null; embed: boolean };

// `[[名前]]`（`/` を含まない）は `attachments/名前` と同じ（サーバーの仕様。送信の途中の本文は、この書き方のまま）
const WIKI_LINK = /(!?)\[\[(?:attachments\/)?([^\]|\r\n/]+)(?:\|([^\]\r\n]*))?\]\]/g;
const MD_LINK_HEAD = /(!?)\[([^\[\]\r\n]+)\]\(attachments\//g;

/**
 * 本文の中の添付のリンクを出現順に集める。括弧の対になる `)` までを名前とする（名前に `(2)` を含めるため）。
 * コードの中も見るが、その分は本文の表示より多く拾うだけで、添付を取りこぼすことはない
 */
export function attachmentRefs(body: string): AttachmentRef[] {
  const out: AttachmentRef[] = [];
  for (const m of body.matchAll(WIKI_LINK)) {
    out.push({ start: m.index, end: m.index + m[0].length, name: m[2], alias: m[3] || null, embed: m[1] === '!' });
  }
  for (const m of body.matchAll(MD_LINK_HEAD)) {
    const from = m.index + m[0].length;
    let depth = 0;
    let i = from;
    for (; i < body.length; i++) {
      const c = body[i];
      if (c === '\r' || c === '\n') break;
      if (c === '(') depth++;
      else if (c === ')') {
        if (depth === 0) break;
        depth--;
      }
    }
    if (i >= body.length || body[i] !== ')') continue;
    out.push({ start: m.index, end: i + 1, name: body.slice(from, i), alias: m[2], embed: m[1] === '!' });
  }
  return out.sort((a, b) => a.start - b.start);
}

/** 本文が参照している添付の名前（小文字）。この名前の添付は本文の中に出るので、別枠に出さない */
export function bodyAttachmentNames(body: string): Set<string> {
  return new Set(attachmentRefs(body).map((r) => r.name.toLowerCase()));
}

/**
 * 返信先の要約などに使う、添付のリンクの文字。埋め込みの画像は「画像」、その他は別名か名前にする（リンクの書き方は消す）。
 * `![[disnans:file/…]]`（送信の途中の書き方）は「添付」
 */
export function attachmentsToText(body: string): string {
  let out = '';
  let last = 0;
  for (const r of attachmentRefs(body)) {
    out += body.slice(last, r.start);
    out += r.embed && isImage(r.name) ? '画像' : (r.alias ?? r.name);
    last = r.end;
  }
  return (out + body.slice(last)).replace(/!\[\[disnans:file\/[^\]]*\]\]/g, '添付');
}
