import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { sharedPath } from './sharedPath';
import { AppError } from './errors';

const DEV_USER_KEY = 'disnans.devUser';
let serverUrl = '';

/** 末尾のスラッシュを落とし、スキームがなければ http:// を補う */
export function normalizeServerUrl(input: string): string {
  // 日本語 IME で入力された全角文字（／：． など）を半角にする
  let s = input.normalize('NFKC').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'http://' + s;
  return s.replace(/\/+$/, '');
}

/** Canonical form of a server URL, for namespaces and comparisons; throws on anything but plain http/https. */
export function canonicalServerUrl(input: string): string {
  const unfolded = input.normalize('NFKC').trim();
  const explicitScheme = unfolded.split('://', 2);
  if (explicitScheme.length === 2 && !/^https?$/i.test(explicitScheme[0])) {
    throw new AppError('サーバー URL は http/https のみ利用できます');
  }
  const normalized = normalizeServerUrl(input);
  if (!normalized) return '';
  const parsed = new URL(normalized);
  const authority = normalized.split('://', 2)[1]?.split(/[/?#]/, 1)[0] ?? '';
  if (
    !/^https?:$/.test(parsed.protocol) || !parsed.hostname || authority.includes('@') ||
    parsed.username || parsed.password || normalized.includes('?') || normalized.includes('#')
  ) {
    throw new AppError('サーバー URL が不正です');
  }
  return parsed.href.replace(/\/+$/, '');
}

/** いま使うサーバーの URL。Pinohub から受け取るまでは空（Tauri の外では空のまま、同じオリジン） */
export function getServerUrl(): string {
  return serverUrl;
}

const serverChangeListeners = new Set<() => void>();

export function onServerChange(fn: () => void): () => void {
  serverChangeListeners.add(fn);
  return () => serverChangeListeners.delete(fn);
}

/** 保存はしない */
export function applyServerUrl(url: string | null): void {
  const before = serverUrl;
  serverUrl = '';
  if (url) {
    try {
      serverUrl = canonicalServerUrl(url);
    } catch {
      serverUrl = normalizeServerUrl(url);
    }
  }
  if (serverUrl === before) return;
  for (const fn of [...serverChangeListeners]) fn();
}

/**
 * 開発用: `?dev_user=alice` で別ユーザーとして振る舞う。タブごとに sessionStorage に覚える。
 */
function initDevUser(): string | null {
  // リリースビルドでは使わない（X-Dev-User も dev_user も送らない）
  if (!import.meta.env.DEV) return null;
  if (typeof window === 'undefined') return null;
  try {
    const p = new URLSearchParams(window.location.search).get('dev_user');
    if (p !== null) {
      setItem(DEV_USER_KEY, p || null, 'session');
      return p || null;
    }
  } catch {
    // 無視
  }
  return getItem(DEV_USER_KEY, 'session');
}

export const devUser: string | null = initDevUser();

function withDevQuery(url: string): string {
  if (!devUser) return url;
  return url + (url.includes('?') ? '&' : '?') + 'dev_user=' + encodeURIComponent(devUser);
}

export function apiUrl(path: string): string {
  return getServerUrl() + path;
}

export function authHeaders(): Record<string, string> {
  return devUser ? { 'X-Dev-User': devUser } : {};
}

/**
 * `User.avatar_url` を <img> で使える URL にする。自分で設定したアバターはサーバーからの相対パス
 * （`/api/avatars/{id}`）なので、サーバーの URL を前に付ける。Tailscale の画像はそのまま
 */
export function avatarSrc(url: string): string {
  return url.startsWith('/') ? withDevQuery(apiUrl(url)) : url;
}

export function isCustomAvatar(url: string | null | undefined): boolean {
  return !!url && url.startsWith('/api/avatars/');
}

// 共有フォルダのファイルは、同じパスのまま中身が上書きされる。添付は上書きできないが、同じ ID の中身が置き換わったことのある
// 添付がある。`v`（中身の版）を URL に入れると、中身が変わったあとは表示中の画像も読み直され、以前のサーバーが
// 「1 年間使い続けてよい」と返した応答も使われない（ので、`v` の無い URL は作らない）。
// サーバーが返した版を入れた URL は、確認なしで使い続けられる。版を返さないサーバーでは、大きさなどで代える
export function sharedFileUrl(path: string, entry: { size: number; modified: number; version?: string }): string {
  return withDevQuery(apiUrl(`${sharedPath(path)}?v=${entry.version ?? `${entry.modified}-${entry.size}`}`));
}

/**
 * 添付の項目の URL に入れる版。`version` はサーバーが一覧の項目に足すもので、`SharedEntry` の型には無い
 * （型に足すと、以前の型で作ったサーバーがビルドできなくなる）
 */
export function entryVersion(entry: { size: number; version?: string }): string | number {
  return entry.version ?? entry.size;
}

/** <img> などヘッダーを付けられない場所で使う URL。`version` は添付の今の中身を見分ける値（`entryVersion`。一覧に無ければ大きさ） */
export function fileUrl(id: string, version: string | number, thumb = false): string {
  return withDevQuery(apiUrl(`/api/files/${encodeURIComponent(id)}${thumb ? '/thumb' : ''}?v=${version}`));
}
