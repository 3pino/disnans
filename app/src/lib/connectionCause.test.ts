import { describe, expect, it } from 'vitest';
import { ASK_ADMIN, type PinohubServer } from '@3pino/app-kit-web/pinohub';
import { causeOf, causeText, WAITING, type CauseInput, type Probe } from './connectionCause';

const server = (more: Partial<PinohubServer> = {}): PinohubServer => ({
  phase: 'connected',
  installed: true,
  denied: false,
  v: 1,
  url: 'http://100.64.0.1:8100',
  login: 'bob',
  state: 'connected',
  error: '',
  version: '0.3.17',
  tailnet: 'running',
  serverPeer: 'online',
  problem: '',
  overridden: false,
  ...more,
});

const of = (more: Partial<CauseInput>) => causeOf({ server: null, probe: null, facts: { online: true, autoTime: true }, android: false, ...more });
const http = (status: number, reason: string | null = null, health: 'unknown' | 'ok' | 'unhealthy' | 'old' = 'unknown'): Probe => ({
  kind: 'http',
  status,
  reason,
  health,
});

describe('利用者が直せる原因', () => {
  it('Pinohub の状態は、その表示と操作', () => {
    const found = of({ server: server({ phase: 'stopped', state: 'off' }) });
    expect(found.view.title).toBe('Pinohub が停止中');
    expect(found).toMatchObject({ fix: 'pinohub', sure: true });
    expect(of({ server: server({ phase: 'missing', installed: false }) }).view).toEqual({ title: 'Pinohub が必要', action: 'Pinohub をインストール' });
    // Just stopped: still "connecting"
    expect(of({ server: { ...server({ phase: 'stopped' }), settling: true } })).toBe(WAITING);
  });

  it('オフラインは、Android ではネットワークの設定、PC では 2 行目のみ', () => {
    const offline = { online: false, autoTime: true };
    expect(of({ facts: offline, android: true })).toMatchObject({ fix: 'network', view: { title: 'オフライン', action: 'ネットワークの設定' } });
    const pc = of({ facts: offline });
    expect(pc.fix).toBeNull();
    expect(causeText(pc.view)).toBe('オフライン。ネットワークに接続してください');
    expect(pc.view.path?.[0]).toMatchObject({ kind: 'bad', state: 'オフライン' });
  });

  it('接続先の誤り: サーバーの理由コードか、名前が引けない', () => {
    for (const probe of [http(401, 'not_tailnet'), http(403, 'host_not_allowed')]) {
      expect(of({ probe })).toMatchObject({ fix: 'pinohub', sure: true, view: { title: '接続先が見つかりません' } });
    }
    expect(of({ probe: { kind: 'dns' } })).toMatchObject({ sure: false, view: { title: '接続先が見つかりません' } });
  });

  it('Android で Pinohub は接続済みなのに届かない: Pinohub を経由していない', () => {
    const input = { server: server(), probe: { kind: 'timeout' } as Probe };
    expect(of({ ...input, android: true }).view.title).toBe('Pinohub を経由していません');
    // On a PC that does not happen: the server is down
    expect(of(input).view.title).toBe('サーバーが停止中');
    // The name is not resolved only by this app: the account and the server's address are right
    const dns = { server: server(), probe: { kind: 'dns' } as Probe };
    expect(of({ ...dns, android: true }).view.title).toBe('Pinohub を経由していません');
    expect(of(dns).view.title).toBe('接続先が見つかりません');
  });

  it('Android の証明書の失敗は、自動の時刻がオフなら時刻', () => {
    const probe: Probe = { kind: 'certificate' };
    expect(of({ probe, android: true, facts: { online: true, autoTime: false } })).toMatchObject({ fix: 'time', view: { title: '時刻がずれています' } });
    expect(of({ probe, android: true }).view.title).toBe('証明書を確認できません');
  });
});

describe('サーバーが返事をするとき', () => {
  it('Pinohub やネットワークを原因にしない', () => {
    for (const phase of ['missing', 'stopped', 'unset'] as const) {
      const found = of({ server: server({ phase }), probe: { kind: 'reachable' }, facts: { online: false, autoTime: true } });
      expect(found).toMatchObject({ fix: null, sure: false, view: { title: 'サーバーに接続できません' } });
    }
  });

  it('エラーの応答があるなら、Pinohub の古い状態を原因にしない', () => {
    const late = server({ state: 'connecting', phase: 'connecting', serverPeer: 'offline' });
    expect(of({ server: late, probe: http(503, null, 'unhealthy') }).view.title).toBe('サーバーでエラー');
    expect(of({ server: server({ phase: 'stopped', state: 'off' }), probe: http(401, 'unknown_device') }).view.title).toBe('サーバーがこのデバイスを確認できません');
  });
});

describe('サーバーの管理者が直す原因', () => {
  const titles: [Probe, string][] = [
    [{ kind: 'refused' }, 'サーバーが停止中'],
    [http(404, null, 'old'), 'サーバーの更新が必要'],
    [http(500), 'サーバーでエラー'],
    [http(502, null, 'unhealthy'), 'サーバーでエラー'],
    [http(500, 'tailscale_unavailable'), 'サーバーで利用者を確認できません'],
    [http(401, 'no_identify'), 'サーバーで利用者を確認できません'],
    [http(401, 'unknown_device'), 'サーバーがこのデバイスを確認できません'],
    [http(401, 'tagged_device'), 'サーバーがこのデバイスを確認できません'],
    [http(401), 'サーバーの認証に失敗'],
    [{ kind: 'certificate' }, '証明書を確認できません'],
    [{ kind: 'network' }, 'サーバーに接続できません'],
    [{ kind: 'reachable' }, 'サーバーに接続できません'],
    [http(404, null, 'ok'), 'サーバーに接続できません'],
  ];

  it.each(titles)('%o は「%s」と問い合わせの文のみ', (probe, title) => {
    const found = of({ probe });
    expect(found.view.title).toBe(title);
    expect(found.view.detail).toBe(ASK_ADMIN);
    expect(found.view.action).toBeUndefined();
    expect(found.fix).toBeNull();
  });

  it('再起動でも起きる失敗は、確かと言わない', () => {
    for (const probe of [{ kind: 'refused' } as Probe, http(500), { kind: 'network' } as Probe]) expect(of({ probe }).sure).toBe(false);
    expect(of({ probe: http(401, 'unknown_device') }).sure).toBe(true);
  });

  it('Pinohub から分かる原因を、サーバーの応答より先に出す', () => {
    const found = of({ server: server({ state: 'connecting', phase: 'connecting', serverPeer: 'offline' }), probe: { kind: 'timeout' } });
    expect(found.view.title).toBe('サーバーのデバイスがオフライン');
  });
});

describe('待てば直る', () => {
  it('調べる前と、tailnet の起動中は「接続中」', () => {
    expect(of({})).toBe(WAITING);
    expect(of({ server: server({ tailnet: 'starting' }), probe: { kind: 'network' } })).toBe(WAITING);
  });
});
