// 接続できない原因の判定。Pinohub が返す状態と、サーバーに 1 回尋ねた結果から、画面に出す内容を決める。
// 利用者が直せるものは操作を、サーバーの管理者が直すものは問い合わせの文を、待てば直るものは「接続中」を出す。
import {
  ASK_ADMIN,
  CONNECTING,
  blockedView,
  causeView,
  connectionPath,
  type ConnectionStop,
  type ConnectionView,
  type PinohubServer,
} from '@3pino/app-kit-web/pinohub';

/** サーバーに尋ねた結果（client-core の `Probe`） */
export type Probe =
  | { kind: 'reachable' | 'dns' | 'refused' | 'certificate' | 'timeout' | 'network' }
  | { kind: 'http'; status: number; reason: string | null; health: 'unknown' | 'ok' | 'unhealthy' | 'old' };

/** デバイスの状態。`online` は VPN 以外のネットワークがあるか、`autoTime` は日時が自動で設定されるか */
export type Facts = { online: boolean; autoTime: boolean };

/** 利用者が押せる操作 */
export type Fix = 'pinohub' | 'network' | 'time';

export type Cause = {
  view: ConnectionView;
  /** 押せる操作（利用者が直せる原因のみ） */
  fix: Fix | null;
  /** 一時的な失敗ではないと言える（15 秒を待たずに出す） */
  sure: boolean;
};

export const WAITING: Cause = { view: CONNECTING, fix: null, sure: false };

export type CauseInput = {
  /** Pinohub の返事（まだ無い・Tauri の外では null） */
  server: PinohubServer | null;
  /** サーバーに尋ねた結果（まだ無ければ null） */
  probe: Probe | null;
  facts: Facts;
  android: boolean;
};

export function causeOf({ server, probe, facts, android }: CauseInput): Cause {
  const at = (stop: ConnectionStop, state: string, unknownFrom?: ConnectionStop) => connectionPath(stop, state, { android, unknownFrom });
  const admin = (title: string, stop: ConnectionStop, state: string, sure = true): Cause => ({
    view: { title, detail: ASK_ADMIN, path: at(stop, state) },
    fix: null,
    sure,
  });
  const notFound = (sure: boolean): Cause => ({
    view: {
      title: '接続先が見つかりません',
      detail: 'アカウントとサーバーを確認してください',
      path: at(2, '見つからない'),
      action: 'Pinohub を開く',
    },
    fix: 'pinohub',
    sure,
  });
  const stopped = () => admin('サーバーが停止中', 3, '停止中', false);
  const unknown: Cause = {
    view: { title: 'サーバーに接続できません', detail: ASK_ADMIN, path: at(3, '応答なし', 1) },
    fix: null,
    sure: false,
  };

  const fromStatus = ({ status, reason, health }: Extract<Probe, { kind: 'http' }>): Cause => {
    if (reason === 'tailscale_unavailable' || reason === 'no_identify') {
      return admin('サーバーで利用者を確認できません', 3, '利用者を確認できない', status !== 500);
    }
    if (status === 401 || status === 403) {
      if (reason === 'not_tailnet' || reason === 'host_not_allowed') return notFound(true);
      if (reason === 'unknown_device' || reason === 'tagged_device') {
        return admin('サーバーがこのデバイスを確認できません', 3, 'デバイスを確認できない');
      }
      return status === 401 && !reason ? admin('サーバーの認証に失敗', 3, '認証に失敗') : unknown;
    }
    if (status === 404 && health === 'old') return admin('サーバーの更新が必要', 3, '更新が必要');
    if (status >= 500 || health === 'unhealthy') return admin('サーバーでエラー', 3, 'エラー', false);
    return unknown;
  };

  // サーバーが返事をするなら、Pinohub とネットワークは原因ではない（reachable は、チャットの接続のみが失敗している）
  if (probe?.kind === 'reachable') return unknown;
  if (probe?.kind === 'http') return fromStatus(probe);
  if (server) {
    const blocked = blockedView(server, android);
    if (blocked) return blocked.busy ? WAITING : { view: blocked, fix: 'pinohub', sure: true };
  }
  if (!facts.online) {
    return {
      view: {
        title: 'オフライン',
        detail: android ? undefined : 'ネットワークに接続してください',
        path: at(0, 'オフライン'),
        action: android ? 'ネットワークの設定' : undefined,
      },
      fix: android ? 'network' : null,
      sure: true,
    };
  }
  if (server) {
    const known = causeView(server, android);
    if (known) return known.busy ? WAITING : { view: known, fix: known.action ? 'pinohub' : null, sure: true };
  }
  if (!probe) return WAITING;

  switch (probe.kind) {
    case 'certificate':
      if (android && !facts.autoTime) {
        return {
          view: { title: '時刻がずれています', path: at(3, '証明書のエラー'), action: '時刻の設定' },
          fix: 'time',
          sure: true,
        };
      }
      return admin('証明書を確認できません', 3, '証明書のエラー');
    case 'refused':
      return stopped();
    case 'dns':
    case 'timeout':
    case 'network':
      // Pinohub はサーバーに接続しているのに、このアプリが届かない（Android: AdGuard や VPN の設定。名前が引けない場合も）
      if (android && server?.state === 'connected') {
        return {
          view: { title: 'Pinohub を経由していません', path: at(1, '経由していない'), action: 'Pinohub を開く' },
          fix: 'pinohub',
          sure: false,
        };
      }
      if (probe.kind === 'dns') return notFound(false);
      return server?.serverPeer === 'online' ? stopped() : unknown;
  }
}

/** 通知などの 1 文: 何が起きたか。2 行目は、誰が直すか */
export function causeText(view: ConnectionView): string {
  return view.detail ? `${view.title}。${view.detail}` : view.title;
}
