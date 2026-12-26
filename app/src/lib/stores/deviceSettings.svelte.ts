import { osName } from '../platform';
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import { devUser, getServerUrl } from '../config';
import { createDeviceApi, type DeviceApi, type DeviceView } from '../transport/device';
import { tauriInvoke } from '../transport/tauri';
import type { OrientationMode } from '../orientation';
import { DEVICE_DEFAULTS, fillDeviceDefaults, legacyDeviceValues, reportSettingsError, type Raw } from '../settingsModel';
import { createRefreshGate } from '@3pino/app-kit-web/core/refreshGate';
import { commandErrorForLog, errorForLog } from '../logSafe';
import { isConnectionFailure } from '../connection';

/** デバイスごとの設定の起動時キャッシュ（サーバーの値を受けるたびに書き直す。起動直後に使える） */
export const DEVICE_CACHE_KEY = 'disnans.devicePrefs';
/** このデバイスの名前（このデバイスだけ。登録のときに送る）。正本は local/device.json で、これはそのコピー（以前の版も読む） */
export const DEVICE_NAME_KEY = 'disnans.deviceName';

/** 名前の正本（local/device.json）との合わせ */
export type DeviceNameStore = {
  /** WebView の値を渡し、使う名前を受け取る。'' は WebView 側で消した名前、null は WebView にまだ何も無い */
  sync: (local: string | null) => Promise<string | null>;
  save: (name: string) => Promise<void>;
};

/** デバイスの名前の既定（OS の名前。ホスト名は取れないので付けない。後で変えられる） */
export function defaultDeviceName(os: string): string {
  switch (os) {
    case 'windows':
      return 'Windows';
    case 'linux':
      return 'Linux';
    case 'android':
      return 'Android';
    case 'ios':
      return 'iOS';
    default:
      return 'このデバイス';
  }
}

export type DeviceDeps = {
  /** デバイスの API（Tauri のデバイス。Windows・Linux・Android） */
  api: DeviceApi;
  get: (key: string) => string | null;
  set: (key: string, value: string | null) => void;
  defaultName: () => string;
  /** 名前の正本。省くと get / set の値だけ */
  names?: DeviceNameStore;
  /** 時刻（ミリ秒）。再読み込みの間引きに使う。省くと Date.now */
  now?: () => number;
};

/**
 * デバイスごとの設定（`/api/me/devices/{id}/prefs`）。このデバイスの ID で読み書きする。
 * 起動時にデバイスを登録し、設定を読む。値が無いときは、以前の localStorage の値を一度だけ取り込む（サーバーに無いときだけ）。
 * 他のデバイスの変更はイベントで届かないので、起動時と設定画面を開いたとき（refresh）に読み直す。
 * 書き込みは順番に送り、キャッシュ（localStorage）にも残す。
 */
export class DeviceSettings {
  /** 表示と保存に使う設定（Rust が正規化したもの。キャッシュ → サーバーの順に置き換わる。書き込みは全体を送り、Rust が正規化する） */
  raw = $state.raw<Raw>({ ...DEVICE_DEFAULTS });
  /** 起動時の読み込みが済んだか（失敗しても true。手元の値で動く） */
  ready = $state(false);
  /** サーバーの値を読めたか（読めていない間は、保存の移行などサーバーへ書く判断をしない） */
  synced = $state(false);

  private id: string | null = null;
  private started = false;
  private queue: Promise<void> = Promise.resolve();
  private loading: Promise<void> = Promise.resolve();
  private connected: () => boolean = () => true;
  /** 送っていない（送信中の）書き込みの数 */
  private pending = 0;
  private listeners = new Set<() => void>();
  /** 書き込み（ローカルの変更）の回数。再読み込みの途中で変わっていたら、読んだ値で上書きしない（同期のあと） */
  private version = 0;
  /** まだサーバーの値と合わせていない間に変えた項目。読んだサーバーの値の上に、この項目だけを重ねる */
  private unsent = new Set<string>();
  private gate: { allow(): boolean };

  constructor(private deps: DeviceDeps) {
    this.gate = createRefreshGate(deps.now);
    let cached: unknown = null;
    try {
      cached = JSON.parse(deps.get(DEVICE_CACHE_KEY) ?? 'null') as unknown;
    } catch {
      cached = null;
    }
    // キャッシュが無ければ、以前の localStorage の値から始める（取り込みは start で、サーバーに無いときに行う）
    const legacy = legacyDeviceValues(deps.get);
    // 古いキャッシュ（フォルダごとの表示を持たない）には、以前の一覧の表示だけを足す（他の以前の値は、キャッシュがあれば使わない）
    const base: Raw =
      cached !== null && typeof cached === 'object'
        ? { ...(legacy.explorerDirs !== undefined ? { explorerDirs: legacy.explorerDirs } : {}), ...(cached as Raw) }
        : legacy;
    this.raw = fillDeviceDefaults(base as Raw);
  }

  // ---- 値（リアクティブ） ----

  get inputId(): string {
    return typeof this.raw.inputId === 'string' ? this.raw.inputId : '';
  }
  get output(): Raw | null {
    const o = this.raw.output;
    return o && typeof o === 'object' ? (o as Raw) : null;
  }
  get deviceKind(): string | null {
    return typeof this.raw.deviceKind === 'string' ? this.raw.deviceKind : null;
  }
  get hideNavigationBar(): boolean {
    return this.raw.hideNavigationBar === true;
  }
  /** Android の操作の合図（通知の振動とは別）。未設定の既定は有効。 */
  get hapticsEnabled(): boolean {
    return this.raw.hapticsEnabled !== false;
  }
  get orientation(): OrientationMode {
    return this.raw.orientation as OrientationMode;
  }
  get pluginsDisabled(): string[] {
    return this.raw.pluginsDisabled as string[];
  }
  get pluginsDevDir(): string | null {
    return typeof this.raw.pluginsDevDir === 'string' ? this.raw.pluginsDevDir : null;
  }

  /** 値が変わったとき（読み込み・変更のあと）に呼ぶ関数を登録する。返り値で外す */
  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** このデバイスの名前（保存したもの。なければ OS の名前） */
  deviceName(): string {
    const saved = this.deps.get(DEVICE_NAME_KEY)?.trim();
    return saved ? saved : this.deps.defaultName();
  }

  // ---- 変更 ----

  /** 1項目を変えて保存する（キャッシュにはすぐ残す。サーバーへは順番に送る） */
  set(key: string, value: unknown): void {
    // サーバーと合わせる前の変更は、送らずに覚える（既定の全体を送って、サーバーの値を消さないため）
    if (!this.synced) this.unsent.add(key);
    this.commit({ ...this.raw, [key]: value });
  }

  /** このデバイスの名前を変える（登録し直す）。空なら OS の名前に戻す */
  async renameDevice(name: string): Promise<void> {
    const trimmed = name.trim();
    // 失敗を呼び出し側へ返す。先にローカル名を変えると、失敗しても
    // 次の起動の登録でその名前を再送してしまうため、成功してから保存する。
    if (this.id) {
      await this.deps.api.register(this.id, trimmed || this.deps.defaultName());
    }
    this.deps.set(DEVICE_NAME_KEY, trimmed === '' ? null : trimmed);
    // 正本への保存に失敗しても、次の起動で WebView の値を取り込む
    await this.deps.names?.save(trimmed).catch((e: unknown) => console.warn('could not save the device name', commandErrorForLog(e)));
  }

  /** 名前を正本と合わせる。失敗したら WebView の名前のまま */
  private async syncName(): Promise<void> {
    const names = this.deps.names;
    if (!names) return;
    try {
      const saved = this.deps.get(DEVICE_NAME_KEY);
      // 設定のキャッシュがあるのに名前が無いのは、消した名前。どちらも無ければ、WebView はまだ何も持たない
      const name = await names.sync(saved ?? (this.deps.get(DEVICE_CACHE_KEY) === null ? null : ''));
      if (name !== saved) this.deps.set(DEVICE_NAME_KEY, name);
    } catch (e) {
      console.warn('could not read the device name', commandErrorForLog(e));
    }
  }

  // ---- 読み込み ----

  /** 接続の状態を受け取る（1 回）。つながっていない間の失敗は表示せず、つながったら読み直す。返り値で解除 */
  follow(link: { up: () => boolean; subscribe: (fn: (up: boolean) => void) => () => void }): () => void {
    this.connected = link.up;
    return link.subscribe((up) => {
      if (up) void this.load();
    });
  }

  /** 起動のあとに1回呼ぶ。デバイスを登録し、設定を読む（無ければ、いまの値を送って作る） */
  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    try {
      this.id = await this.deps.api.id();
      await this.syncName();
      await this.load();
    } catch (e) {
      this.loadFailed(e);
    } finally {
      this.ready = true;
    }
  }

  /** まだサーバーの値を読めていなければ、登録して読む。重なった呼び出しは順に行う */
  private load(): Promise<void> {
    this.loading = this.loading.then(async () => {
      const id = this.id;
      if (!id || this.synced) return;
      try {
        await this.deps.api.register(id, this.deviceName());
        this.settle(await this.deps.api.read(id));
        this.notify();
      } catch (e) {
        this.loadFailed(e);
      }
    });
    return this.loading;
  }

  /** 接続の失敗は記録のみ（接続の表示がある）。例外の文は画面に出さない */
  private loadFailed(e: unknown): void {
    console.warn('could not read the device settings', commandErrorForLog(e));
    if (this.connected() && !isConnectionFailure(e)) reportSettingsError('デバイスの設定を読み込めませんでした');
  }

  /**
   * サーバーから読み直す（設定画面を開いたとき、ウィンドウに戻ったとき）。
   * 書き込みの途中は読まない。最短 REFRESH_MIN_MS の間隔（それより頻繁な呼び出しは何もしない）。
   * quiet なら、失敗を利用者に表示せず記録のみにする（オフラインで戻ったときの連続の通知を避ける）。
   */
  async refresh(opts: { quiet?: boolean } = {}): Promise<void> {
    if (!this.id || this.pending > 0) return;
    if (!this.gate.allow()) return;
    // まだ同期していない（最初の読みが失敗した）なら、登録からやり直す
    if (!this.synced) return this.load();
    const before = this.version;
    try {
      const view = await this.deps.api.read(this.id);
      // 読んでいるあいだの変更は上書きしない
      if (this.pending === 0 && this.version === before && view.saved) this.apply(view.prefs);
      this.notify();
    } catch (e) {
      if (opts.quiet) console.warn('could not read the device settings', commandErrorForLog(e));
      else this.loadFailed(e);
    }
  }

  // ---- 内部 ----

  private apply(prefs: unknown): void {
    this.raw = fillDeviceDefaults(prefs as Raw);
    this.deps.set(DEVICE_CACHE_KEY, JSON.stringify(this.raw));
    this.notify();
  }

  /**
   * サーバーの読みを、手元の値に取り込む（最初の同期）。
   * サーバーに無ければ、今の値を送って作る。あれば、サーバーの値（知らない項目を含む）を土台にし、
   * まだ送っていない変更だけを重ねて、その結果を送り返す。これで、他の項目（例: 入力機器）を既定で消さない。
   */
  private settle(view: DeviceView): void {
    const local = [...this.unsent];
    this.unsent.clear();
    this.synced = true;
    if (!view.saved) {
      this.commit(this.raw);
      return;
    }
    const server = typeof view.prefs === 'object' && view.prefs !== null && !Array.isArray(view.prefs) ? (view.prefs as Raw) : {};
    const next: Raw = { ...server };
    // サーバーにフォルダごとの表示が無いとき（読みは既定で補った値を返すので、項目が無いか、空のとき）だけ、以前の一覧（localStorage）を取り込む
    const serverDirs = server.explorerDirs;
    const noDirs = serverDirs === undefined || (typeof serverDirs === 'object' && serverDirs !== null && Object.keys(serverDirs).length === 0);
    const imported = noDirs ? legacyDeviceValues(this.deps.get).explorerDirs : undefined;
    if (imported !== undefined) next.explorerDirs = imported;
    for (const key of local) next[key] = this.raw[key];
    this.apply(next);
    if (local.length > 0 || imported !== undefined) this.push(this.raw);
  }

  private commit(next: Raw): void {
    this.version++;
    this.raw = next;
    this.deps.set(DEVICE_CACHE_KEY, JSON.stringify(next));
    this.notify();
    // 同期の前は送らない（settle が、読んだ値と合わせて送る）
    if (this.id && this.synced && this.raw === next) this.push(next);
  }

  /** 書き込みを順番に送る。送っている間に、さらに変えていなければ、サーバーの返事に合わせる */
  private push(body: Raw): void {
    const api = this.deps.api;
    const id = this.id;
    if (!id) return;
    this.pending++;
    this.queue = this.queue.then(async () => {
      try {
        const view = await api.write(id, body);
        if (this.pending === 1 && this.raw === body) this.apply(view.prefs);
      } catch (e) {
        console.warn('could not save the device settings', commandErrorForLog(e));
        reportSettingsError('デバイスの設定を保存できませんでした');
      } finally {
        this.pending--;
      }
    });
  }

  private notify(): void {
    for (const fn of [...this.listeners]) {
      try {
        fn();
      } catch (e) {
        console.error('a device settings subscriber failed', errorForLog(e));
      }
    }
  }
}

function realDeps(): DeviceDeps {
  return {
    api: createDeviceApi(tauriInvoke, { server: () => getServerUrl(), devUser }),
    get: (key) => getItem(key),
    set: (key, value) => setItem(key, value),
    defaultName: () => defaultDeviceName(osName()),
    names: {
      sync: (local) => tauriInvoke<string | null>('client_device_name', { local }),
      save: (name) => tauriInvoke<void>('client_set_device_name', { name }),
    },
  };
}

export const deviceSettings = new DeviceSettings(realDeps());
