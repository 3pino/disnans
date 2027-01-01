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

/** Canonical form for the Windows/Linux shared-file namespace; browser legacy behavior stays above. */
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

/** 接続先のサーバーが変わったとき（旧サーバーの手元のキャッシュを捨てるため）に呼ばれる。解除関数を返す */
export function onServerChange(fn: () => void): () => void {
  serverChangeListeners.add(fn);
  return () => serverChangeListeners.delete(fn);
}

/** 使う URL を差し替える（保存はしない。Pinohub から受け取った値は stores/pinohubServer が入れる） */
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

/** 自分で設定したアバターか（Tailscale のプロフィール画像ではない） */
export function isCustomAvatar(url: string | null | undefined): boolean {
  return !!url && url.startsWith('/api/avatars/');
}

// 添付も共有フォルダのファイルも、同じ ID・パスのまま中身が上書きされる。`v`（中身の大きさなど）を URL に入れると、表示中の画像も
// 読み直され、以前のサーバーが「1 年間使い続けてよい」と返した応答も使われない（ので、`v` の無い URL は作らない）

/** 共有フォルダのファイルの URL（<a> や <img> で使う。`/api/shared/<パス>`。dev_user は付く） */
export function sharedFileUrl(path: string, entry: { size: number; modified: number }): string {
  return withDevQuery(apiUrl(`${sharedPath(path)}?v=${entry.modified}-${entry.size}`));
}

/** <img> などヘッダーを付けられない場所で使う URL。`size` は添付の今の大きさ */
export function fileUrl(id: string, size: number, thumb = false): string {
  return withDevQuery(apiUrl(`/api/files/${encodeURIComponent(id)}${thumb ? '/thumb' : ''}?v=${size}`));
}
