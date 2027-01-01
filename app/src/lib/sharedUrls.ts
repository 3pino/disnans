import { apiUrl, entryVersion, fileUrl, sharedFileUrl } from './config';
import { isImage, isPdf } from './fileLink';
import { PDF_THUMB_MAX_BYTES } from '@3pino/viewer-kit-web/viewers/pdfThumb';
import type { SharedEntry } from './protocol/SharedEntry';

export function href(e: SharedEntry): string {
  return sharedFileUrl(e.path, e);
}

/**
 * ゴミ箱の中の項目（trash あり）は、消えた添付の ID を使わず、
 * いつも共有フォルダのパスで読む（.trash の中身は読める）。ふつうの添付は ID の URL（縮小版は thumb）。他は共有フォルダのパス
 */
export function readUrl(e: SharedEntry, thumb = false): string {
  if (!e.trash && e.file_id) return fileUrl(e.file_id, entryVersion(e), thumb);
  return sharedFileUrl(e.path, e);
}

/** 添付は縮小版（WebP）、共有フォルダの画像は原本。画像でなければ無し */
export function thumbUrl(e: SharedEntry): string | null {
  if (e.kind === 'dir' || !isImage(e.name, e.mime)) return null;
  return readUrl(e, true);
}

/**
 * このサーバーが作る PDF のサムネイル（1 ページ目の WebP）の URL。`pdfUrl` は、その PDF を読む URL（`readUrl` が返す形）。
 * 添付（`/api/files/<ID>`）は `/thumb`、共有フォルダ（`/api/shared/<パス>`）は `?thumb=1`。このサーバーのファイルでない URL は null（自分で描く）。
 */
export function serverPdfThumbUrl(pdfUrl: string): string | null {
  try {
    const here = typeof location === 'undefined' ? undefined : location.href;
    const url = new URL(pdfUrl, here);
    if (url.origin !== new URL(apiUrl('/'), here).origin) return null;
    const files = new URL(apiUrl('/api/files/'), here).pathname;
    const shared = new URL(apiUrl('/api/shared/'), here).pathname;
    const path = url.pathname;
    if (path.startsWith(files) && path.length > files.length && !path.slice(files.length).includes('/')) {
      url.pathname = `${path}/thumb`;
      return url.toString();
    }
    if (path.startsWith(shared) && path.length > shared.length) {
      url.searchParams.set('thumb', '1');
      return url.toString();
    }
  } catch {
    // 解釈できない URL は、このサーバーのものではない
  }
  return null;
}

/** 大きすぎる PDF・PDF でなければ無し */
export function pdfSource(e: SharedEntry & { version?: string }): { url: string; key: string } | null {
  if (e.kind === 'dir' || !isPdf(e.name, e.mime) || e.size > PDF_THUMB_MAX_BYTES) return null;
  // 添付の更新時刻は上書きで変わらないので、版があれば入れる
  const key = `${e.path}:${e.modified}:${e.size}`;
  return { url: readUrl(e), key: e.version ? `${key}:${e.version}` : key };
}
