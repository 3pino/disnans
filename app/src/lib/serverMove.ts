// サーバーの移転（disnans-server → 3pino Works Server）に合わせた、接続先の自動の書き換え。
// 前の形（`http://<ホスト>:8080`、パスなし）が保存されていれば、同じホストの `:8100/disnans` に移す。
// 新しい URL に実際につながったときだけ移す（つながらなければ前の URL のまま使い続ける。前の待ち受けも、まだ動いている）。
// 失敗したら、しばらく（RETRY_AFTER_MS）は試さない（毎回の起動を待たせないため）。

import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { applyServerUrl, getServerUrl } from './config';
import { saveServerUrl } from './desktopStorage';
import { AppError } from './errors';
import { request } from './transport/http';
import { commandErrorForLog, urlForLog } from './logSafe';

const LEGACY_PORT = '8080';
const NEW_PORT = '8100';
const NEW_PATH = '/disnans';
const PROBE_TIMEOUT_MS = 4_000;
const RETRY_AFTER_MS = 6 * 60 * 60 * 1000;
const FAILED_AT_KEY = 'disnans.serverMove.failedAt';

/** 前の形の URL なら、移転先の URL を返す。それ以外（パス付き・別のポート・不正な値）は null */
export function movedServerUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(parsed.protocol) || parsed.port !== LEGACY_PORT) return null;
  if (parsed.pathname !== '/' || parsed.search || parsed.hash || parsed.username || parsed.password) return null;
  parsed.port = NEW_PORT;
  return parsed.origin + NEW_PATH;
}

export type MoveDeps = {
  current: () => string;
  /** 移転先に届くか（自分のユーザーが返れば届いた） */
  probe: (url: string) => Promise<unknown>;
  /** 保存する。保存できたら true */
  save: (url: string) => Promise<boolean>;
  now: () => number;
  failedAt: () => number | null;
  setFailedAt: (ms: number | null) => void;
};

/** 保存済みの接続先が前の形なら、移転先へ書き換える。書き換えたら新しい URL を返す */
export async function moveLegacyServer(deps: MoveDeps = defaultDeps()): Promise<string | null> {
  const target = movedServerUrl(deps.current());
  if (!target) return null;
  const failed = deps.failedAt();
  if (failed !== null && deps.now() - failed < RETRY_AFTER_MS) return null;
  try {
    await deps.probe(target);
    if (!(await deps.save(target))) throw new AppError('接続先を保存できませんでした');
  } catch (e) {
    console.warn('[server-move] could not move to the new server address; keeping the old one', commandErrorForLog(e));
    deps.setFailedAt(deps.now());
    return null;
  }
  deps.setFailedAt(null);
  console.info(`[server-move] moved the server to ${urlForLog(target)}`);
  return target;
}

function defaultDeps(): MoveDeps {
  return {
    current: getServerUrl,
    probe: (url) => request('GET', '/api/me', undefined, url, { timeoutMs: PROBE_TIMEOUT_MS }),
    save: async (url) => {
      const result = await saveServerUrl(url);
      if (result.status === 'shared') {
        applyServerUrl(url);
        return true;
      }
      return result.status === 'local';
    },
    now: () => Date.now(),
    failedAt: () => {
      const v = Number(getItem(FAILED_AT_KEY));
      return Number.isFinite(v) && v > 0 ? v : null;
    },
    setFailedAt: (ms) => setItem(FAILED_AT_KEY, ms === null ? null : String(ms)),
  };
}
