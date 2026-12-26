// サーバーのアドレスは Pinohub が持つ。このアプリに、接続先の設定は無い。
// 受け取ったアドレスは残しておき、Pinohub が停止中などで渡さないときの起動にも使う
// （接続できる状態なのに、接続しないままにしないため）。
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { blockedView, canConnect, watchPinohubServer, type PinohubServer, type PinohubWatch } from '@3pino/app-kit-web/pinohub';
import { applyServerUrl, canonicalServerUrl, normalizeServerUrl } from '../config';

/** 最後に受け取ったアドレス（Disnans の API のアドレス） */
const LAST_KEY = 'disnans.pinohubServer';
/** その 1 つ前のアドレス（下書きの引き継ぎに使う） */
const PREVIOUS_KEY = 'disnans.previousServer';
/** Pinohub の最初の返事を待つ時間。過ぎたら、前回のアドレスで始める */
export const FIRST_ANSWER_MS = 2000;

/** Pinohub が持つサーバーのアドレスから、Disnans の API のアドレスを作る */
export function disnansAddress(server: string): string {
  const url = `${server.replace(/\/+$/, '')}/disnans`;
  try {
    return canonicalServerUrl(url);
  } catch {
    return normalizeServerUrl(url);
  }
}

/** 1 つ前に使っていたアドレス。下書きを引き継ぐまで残る（無ければ null） */
export const previousServer = {
  address: (): string | null => getItem(PREVIOUS_KEY),
  /** 下書きを引き継いだ */
  taken: (): void => setItem(PREVIOUS_KEY, null),
};

export type PinohubHandlers = {
  /** 使っているアドレスとは別のアドレスになった。新しいアドレスは保存済みで、読み込み直すと使う */
  moved: (url: string) => void;
  /** Pinohub がサーバーに接続した。切れている接続は、すぐ試す */
  reached: () => void;
};

export class PinohubConnection {
  /** Pinohub の最後の返事（まだ無ければ null） */
  server = $state.raw<PinohubServer | null>(null);
  /** 使っているアドレス（まだ無ければ空） */
  url = $state('');
  /** 接続できない状態（未インストール・停止中・未設定など）の表示。接続できる状態と、返事の前は null */
  readonly blocked = $derived(this.server ? blockedView(this.server) : null);

  /** Pinohub から最後に受け取ったアドレス（未設定と返った後は null） */
  get latest(): string | null {
    return getItem(LAST_KEY);
  }

  private watch: PinohubWatch | null = null;
  private handlers: PinohubHandlers | null = null;

  /** 起動時に 1 回呼ぶ。返り値で購読をやめる。Tauri の外では何も受け取らない */
  start(handlers: PinohubHandlers, watch: typeof watchPinohubServer = watchPinohubServer): () => void {
    this.handlers = handlers;
    const timer = setTimeout(() => this.useLast(), FIRST_ANSWER_MS);
    this.watch = watch((server) => this.told(server));
    return () => {
      clearTimeout(timer);
      this.watch?.stop();
      this.watch = null;
    };
  }

  /** いま読み直す（自分の接続が切れたとき） */
  refresh(): void {
    void this.watch?.refresh();
  }

  private told(server: PinohubServer): void {
    const before = this.server?.phase;
    this.server = server;
    if (canConnect(server) && server.url) {
      this.use(disnansAddress(server.url));
      if (server.phase === 'connected' && before !== 'connected') this.handlers?.reached();
    } else if (server.phase === 'unset') {
      // 利用者が Pinohub のサーバーを消した: 前回のアドレスは、次の起動で使わない。下書きの引き継ぎには残す
      const last = getItem(LAST_KEY);
      if (last) setItem(PREVIOUS_KEY, last);
      setItem(LAST_KEY, null);
    } else {
      this.useLast();
    }
  }

  private use(url: string): void {
    const last = getItem(LAST_KEY);
    if (last !== url) {
      // Back to the address in use before the other one was taken: nothing to carry over from the other one
      if (this.url === url) previousServer.taken();
      else if (last) setItem(PREVIOUS_KEY, last);
      setItem(LAST_KEY, url);
    }
    if (!this.url) this.apply(url);
    else if (this.url !== url) this.handlers?.moved(url);
  }

  private useLast(): void {
    const last = getItem(LAST_KEY);
    if (!this.url && last) this.apply(last);
  }

  private apply(url: string): void {
    applyServerUrl(url);
    this.url = url;
  }
}

export const pinohubServer = new PinohubConnection();
