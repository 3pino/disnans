import { LOCAL_VIEW } from './types';
import type { ScreenFrame, ScreenSettingsPort, ScreenSettingsValue, ScreenShareDeps, ScreenSource } from './types';
import { ScreenReceiver, SCREEN_QUERY, SCREEN_STATE, SCREEN_WATCH } from './receiver.svelte';
import { readCodecs, SCREEN_KEY, VIDEO_CODECS, type VideoCodec } from './video';
import { probeDecoders } from './videoDecode';
import { probeEncoders, webEncodeEnv, type EncodeEnv } from './videoEncode';
import { QUALITY_PRESETS } from './pacing';
import { ScreenSender } from './sender';
import { Audience, WatchSignal, type AudienceState } from './watch';
import type { ScreenVideo, ScreenVideoHandle } from './view';
import { onWindowShown } from '../../windowShown';
import { facingOf, oppositeCamera, stopTracks, switchableCamera, type CameraFacing } from './webCapture';
import { PresetStreamSource, selectScreenSource, WebScreenSource, type ScreenSourcePort, type VideoTarget } from './source';
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';

/** 最後に使ったカメラの向き（デバイスごと。次に開くカメラは、この向き） */
export const CAMERA_FACING_KEY = 'disnans.cameraFacing';
function readFacing(): CameraFacing {
  try { return getItem(CAMERA_FACING_KEY) === 'user' ? 'user' : 'environment'; } catch { return 'environment'; }
}

/** 本体の通話が持つ共有。参加／退出の判断を別のプラグインへ複製しない。 */
export class ScreenShareStore {
  sharing = $state(false);
  starting = $state(false);
  source = $state<ScreenSource>('screen');
  switching = $state(false);
  canSwitchCamera = $state(false);
  /** 次に開くカメラの向き（既定は外カメラ。切り替えると、その向きを覚える） */
  cameraFacing = $state<CameraFacing>(readFacing());
  localStream = $state.raw<MediaStream | null>(null);
  localFrame = $state.raw<ScreenFrame | null>(null);
  viewerOpen = $state(false);
  selectedPeer = $state<string | null>(null);
  readonly settings: ScreenSettingsPort;
  private readonly receiver: ScreenReceiver;
  private readonly now: () => number;
  private sender: ScreenSender | null = null;
  private readonly screenSource: ScreenSourcePort;
  private readonly webSource: WebScreenSource;
  private run: ScreenSourcePort | null = null;
  private epoch = 0;
  private disposed = false;
  private peer = '';
  private wasJoined = false;
  private wasListed = false;
  private knownPeers = new Set<string>();
  private watchTimer: ReturnType<typeof setInterval> | null = null;
  private lastHeartbeat = 0;
  private queryRetries = 0;
  private runSettings: ScreenSettingsValue;
  /** 相手が見ているか（自分の共有を送るかの判断） */
  private readonly audience = new Audience();
  /** 自分が見ているかを伝える間隔 */
  private readonly signal = new WatchSignal();
  /** 合図を伝えたことのある共有者 */
  private knownSharers = new Set<string>();
  /** 映像を表示している場所（通話の画面の列・全画面） */
  private readonly videos = new Set<{ video: ScreenVideo }>();
  /** Android に伝えた「見ている」とコーデック */
  private nativeWatching: string | null = null;
  /** What the decode probe found (null before it has run) */
  private decodable: Promise<VideoCodec[]> | null = null;
  private probedNothing = false;
  /** WebCodecs for encoding what a web capture takes (null: images only) */
  private readonly encodeEnv: EncodeEnv | null;
  /** What WebCodecs can encode here */
  private webCodecs: readonly VideoCodec[] = [];
  private encodersProbed: Promise<void> | null = null;
  /** The encoder of this share failed: images until it stops */
  private videoFailed = false;
  /** The codec being sent (null: images) */
  private videoCodec: VideoCodec | null = null;
  /** 自分の共有を送る相手がいる */
  private wanted = true;
  private reportTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly onVisibility = () => this.report();
  /** デスクトップのウィンドウが見えている（トレイに格納・最小化していない） */
  private windowShown = true;
  private readonly unwatchWindow: () => void;

  constructor(private deps: ScreenShareDeps) {
    this.screenSource = selectScreenSource(deps.capture);
    this.webSource = this.screenSource instanceof WebScreenSource ? this.screenSource : new WebScreenSource();
    this.settings = deps.settings;
    this.runSettings = { ...deps.settings.value };
    this.now = deps.now ?? Date.now;
    this.encodeEnv = deps.encodeEnv === undefined ? webEncodeEnv() : deps.encodeEnv;
    this.receiver = new ScreenReceiver(deps.call, this.now, {
      env: deps.decodeEnv,
      requestKey: (peer) => this.send(SCREEN_KEY, { to: peer }),
      // Video cannot be shown here: say so at once and ask for an image
      changed: () => { this.report(); this.send(SCREEN_QUERY, {}); },
    });
    globalThis.document?.addEventListener('visibilitychange', this.onVisibility);
    this.unwatchWindow = (deps.watchWindow ?? onWindowShown)((shown) => {
      this.windowShown = shown;
      this.report();
    });
  }

  get sharers() { return this.receiver.sharers; }
  get canScreen(): boolean { return this.screenSource.canStart('screen'); }
  get canCamera(): boolean { return this.webSource.canStart('camera'); }
  private sourceFor(source: ScreenSource): ScreenSourcePort { return source === 'camera' ? this.webSource : this.screenSource; }
  private get nativeRelay(): boolean { return this.run?.relay === true; }

  toggleScreen(): Promise<void> { return this.toggle('screen'); }
  toggleCamera(): Promise<void> { return this.toggle('camera'); }
  /** カメラの共有を、プレビューで開いた映像のまま始める（映像は、この後こちらが持ち、止めるときに閉じる） */
  startCamera(stream: MediaStream): Promise<void> {
    this.rememberFacing(facingOf(stream, this.cameraFacing));
    return this.toggle('camera', stream);
  }
  /** 次に開くカメラの向きを覚える */
  rememberFacing(facing: CameraFacing): void {
    this.cameraFacing = facing;
    try { setItem(CAMERA_FACING_KEY, facing); } catch { /* 保存できなくても、この起動の間は覚えている */ }
  }

  private async toggle(source: ScreenSource, preset: MediaStream | null = null): Promise<void> {
    if (this.disposed) { stopTracks(preset); return; }
    if (!preset && (this.starting || (this.sharing && this.source === source))) { this.stop(); return; }
    if (!this.deps.call.joined || !this.deps.call.listed) { stopTracks(preset); this.deps.toast('通話に参加していません', 'error'); return; }
    this.webSource.facing = this.cameraFacing;
    const from = preset ? new PresetStreamSource(preset) : this.sourceFor(source);
    if (!from.canStart(source)) { this.deps.toast(source === 'screen' ? 'この環境では画面を共有できません（見ることはできます）' : 'この環境ではカメラを共有できません', 'error'); return; }
    this.stop();
    const epoch = ++this.epoch;
    this.source = source;
    this.starting = true;
    this.runSettings = { ...this.settings.value };
    try {
      await this.begin(epoch, source, from);
    } catch (error) {
      if (this.current(epoch)) {
        this.stop();
        const failure = from.failure(source, error);
        if (!failure.silent) this.deps.toast(failure.message, 'error');
      }
    } finally {
      if (this.current(epoch)) this.starting = false;
    }
  }

  private current(epoch: number): boolean { return !this.disposed && epoch === this.epoch && this.deps.call.joined; }

  private makeSender(epoch: number): ScreenSender {
    const value = this.runSettings;
    return new ScreenSender({
      call: this.deps.call,
      settings: { value, patch: () => {}, subscribe: () => () => {} },
      now: this.now,
      audience: () => this.audienceState(),
      onStall: (reason) => {
        if (!this.current(epoch)) return;
        if (reason === 'send_failed' || reason === 'left_call') this.stop();
        this.deps.toast('映像を取得できません。共有を停止して、再試行してください', 'error');
      },
      onTune: (value) => {
        if (this.current(epoch)) this.run?.tune(value);
      },
      kind: this.source,
      video: () => this.videoTarget(),
      encodeEnv: this.encodeEnv,
      perFrameBitrate: this.deps.perFrameBitrate,
      maxVideoChars: this.deps.maxVideoChars,
      onVideoFail: (reason) => { if (this.current(epoch)) this.videoFailure(reason); },
      onVideoQuiet: () => { if (this.current(epoch) && this.sharing) this.sendState(true); },
      keyframe: () => this.run?.keyframe?.(),
      hold: (on) => this.run?.hold?.(on),
    });
  }

  /** The video all the other participants can take from this share, or null to send images */
  private videoTarget(): VideoTarget | null {
    const run = this.run;
    if (!run || run.relay || this.videoFailed) return null;
    const mine = run.encodes ? VIDEO_CODECS : this.webCodecs;
    const peers = this.deps.call.participants.filter((p) => !p.self).map((p) => p.peer);
    const codec = this.audience.videoCodec(peers, mine);
    if (!codec) return null;
    const preset = QUALITY_PRESETS[this.runSettings.quality];
    return { codec, bitrate: run.encodes ? preset.bitrate : preset.webBitrate };
  }

  private videoFailure(reason: string): void {
    console.warn('[call] screen: video encoding failed, sending images', reason);
    this.videoFailed = true;
    this.followAudience();
  }

  private async begin(epoch: number, source: ScreenSource, from: ScreenSourcePort): Promise<void> {
    this.run = from; // 許可待ちの stop も、取得番号を持つ橋へ届く
    const acquired = await from.start(source, this.runSettings, {
      onFrame: (frame) => {
        if (!this.current(epoch)) return;
        this.localFrame = frame;
        if (this.sharing && !from.relay) this.sender?.offerNative(frame);
      },
      onEnd: () => { if (this.current(epoch)) this.stop(); },
      ...(from.encodes ? {
        onVideo: (frame) => { if (this.current(epoch) && this.sharing) this.sender?.offerEncoded(frame); },
        onVideoFailed: () => { if (this.current(epoch)) this.videoFailure('capture'); },
      } : {}),
    });
    // 遅い完了は橋が取得番号で破棄する。ここから stop() を呼ぶと新しい取得を止めるので触らない。
    if (!this.current(epoch)) { acquired.discard(); return; }
    const stream = acquired.stream;
    if (stream) {
      const sender = this.makeSender(epoch);
      try { sender.startWeb(stream); }
      catch (error) { sender.stop(); acquired.discard(); throw error; }
      this.sender = sender;
      this.localStream = stream;
    } else if (!from.relay) {
      this.sender = this.makeSender(epoch);
      this.sender.startNative();
    }
    this.sharing = true;
    this.starting = false;
    this.lastHeartbeat = this.now();
    // 始めた直後は、相手の合図が届くまで送る
    this.audience.reset();
    this.wanted = true;
    if (stream) this.trackEnd(stream, epoch);
    this.sendState(true);
    if (stream) {
      if (source === 'camera') void switchableCamera().then((ok) => { if (this.current(epoch) && this.localStream === stream) this.canSwitchCamera = ok; });
    } else if (this.localFrame && !from.relay) this.sender?.offerNative(this.localFrame);
    // 自分のプレビューが出てから決める（出る前に取得を止めない）
    this.reportSoon();
  }

  private trackEnd(stream: MediaStream, epoch: number): void {
    for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
      if (this.current(epoch) && this.localStream === stream) this.stop();
    });
  }

  async switchCamera(): Promise<void> {
    const old = this.localStream;
    if (!old || this.source !== 'camera' || !this.sharing || this.switching || !this.canSwitchCamera) return;
    const epoch = this.epoch;
    this.switching = true;
    let fresh: MediaStream | null = null;
    try {
      fresh = await oppositeCamera(old, this.runSettings.fps, this.cameraFacing);
      if (!this.current(epoch) || this.localStream !== old) { stopTracks(fresh); return; }
      this.rememberFacing(facingOf(fresh, this.cameraFacing === 'environment' ? 'user' : 'environment'));
      const sender = this.makeSender(epoch);
      try { sender.startWeb(fresh); } catch (error) { sender.stop(); throw error; }
      this.sender?.stop();
      this.sender = sender;
      this.localStream = fresh;
      this.trackEnd(fresh, epoch);
      stopTracks(old);
    } catch {
      stopTracks(fresh);
      if (this.current(epoch)) this.deps.toast('カメラを切り替えられませんでした', 'error');
    } finally { if (this.current(epoch)) this.switching = false; }
  }

  stop(): void {
    const wasActive = this.sharing;
    ++this.epoch;
    this.starting = false;
    this.sharing = false;
    this.switching = false;
    this.canSwitchCamera = false;
    this.sender?.stop();
    this.sender = null;
    this.videoFailed = false;
    this.videoCodec = null;
    stopTracks(this.localStream);
    this.localStream = null;
    this.localFrame = null;
    // 自分の映像を全画面で見ていたなら、共有が止まった時点で閉じる（他の人の映像へ勝手に切り替えない）
    if (this.selectedPeer === LOCAL_VIEW) { this.closeViewer(); this.selectedPeer = null; }
    if (wasActive) this.sendState(false); // ネイティブ所有なら off もネイティブだけが送る
    const run = this.run;
    this.run = null;
    if (run) void run.stop().catch(() => this.deps.toast('画面の取得を止められませんでした', 'error'));
  }

  private send(name: string, payload: unknown): void {
    if (!this.deps.call.joined || !this.deps.call.listed) return;
    try { this.deps.call.emit(name, payload); } catch { /* 退出と競合した送信は捨てる */ }
  }
  private sendState(on: boolean): void {
    if (this.nativeRelay) return;
    const vq = this.sender?.videoSeq ?? null;
    this.send(SCREEN_STATE, on ? { on: true, source: this.source, ...(vq === null ? {} : { vq }) } : { on: false });
  }
  private query(): void { if (!this.nativeRelay) this.send(SCREEN_QUERY, {}); }
  private announce(): void {
    if (!this.sharing || this.nativeRelay) return;
    this.sendState(true);
    this.sender?.announce();
  }

  // ---- 見ているかの合図（screen.watch） ----

  /** 映像を表示している場所を登録する。表示をやめたら remove */
  showVideo(video: ScreenVideo): ScreenVideoHandle {
    const entry = { video };
    this.videos.add(entry);
    this.reportSoon();
    return {
      update: (next) => { entry.video = next; this.reportSoon(); },
      remove: () => { if (this.videos.delete(entry)) this.reportSoon(); },
    };
  }

  /** 他の人の映像（remote）か、自分の映像（local）を、いま表示しているか */
  private shows(what: 'remote' | 'local'): boolean {
    // Android は、アプリの画面が表示されているかをネイティブが見る。デスクトップは、ページが表示中のまま窓が隠れることがある
    const hidden = !this.deps.capture.setWatching && (!this.windowShown || globalThis.document?.visibilityState === 'hidden');
    return [...this.videos].some(({ video }) => video[what] && video.visible !== false && (!hidden || video.pip === true));
  }

  private audienceState(): AudienceState {
    return this.audience.state(this.deps.call.participants.filter((p) => !p.self).map((p) => p.peer), this.now());
  }

  /** 画面の更新が終わってから伝える（映像の列が出る前に「見ていない」を送らない） */
  private reportSoon(): void {
    if (this.disposed || this.reportTimer !== null) return;
    this.reportTimer = setTimeout(() => { this.reportTimer = null; this.report(); }, 0);
  }

  /** 見ているかを伝え、自分の共有の送信と取得を、見ている人に合わせる */
  private report(): void {
    if (this.disposed || !this.deps.call.joined) return;
    this.reportWatching();
    this.followAudience();
  }

  /** Finds out once what this device can encode and decode, and tells the sharers what it can decode */
  private probe(): void {
    if (this.encodeEnv && !this.encodersProbed) {
      this.encodersProbed = (this.deps.encoders ?? probeEncoders)(this.encodeEnv).catch(() => []).then((codecs) => {
        if (this.disposed) return;
        this.webCodecs = codecs;
        this.reportSoon();
      });
    }
    if (this.decodable) return;
    this.decodable = (this.deps.decoders ?? probeDecoders)().catch(() => []);
    void this.decodable.then((codecs) => {
      if (this.disposed) return;
      this.probedNothing = codecs.length === 0;
      this.receiver.setSupported(codecs);
      this.report();
    });
  }

  private reportWatching(): void {
    const peers = this.sharers.map((s) => s.peer);
    // 新しい共有者には、すぐ伝える
    if (peers.length === 0 || peers.some((p) => !this.knownSharers.has(p))) this.signal.reset();
    this.knownSharers = new Set(peers);
    const on = this.shows('remote');
    const native = this.deps.capture.setWatching;
    // Android keeps the page running in the background, where only the native side knows nobody is watching:
    // nothing is decoded on a hidden page, except in the picture-in-picture window
    const background = !!native && globalThis.document?.visibilityState === 'hidden' && !this.deps.pipActive?.();
    this.receiver.setWatching(on && !background);
    const codecs = this.receiver.codecs();
    if (native) {
      const state = `${on}:${codecs.join(',')}`;
      if (state === this.nativeWatching) return;
      this.nativeWatching = state;
      void native(on, codecs).catch(() => { this.nativeWatching = null; });
      return;
    }
    if (peers.length === 0 || !this.deps.call.listed) return;
    if (this.signal.due(on, this.now(), codecs.join(','))) this.send(SCREEN_WATCH, codecs.length ? { on, codecs } : { on });
  }

  /** 送信と取得を、見ている人に合わせる。送りを再開して 1 枚送ったら true */
  private followAudience(): boolean {
    if (!this.sharing || !this.run) return false;
    const wanted = this.audienceState().wanted;
    const video = this.videoTarget();
    const codec = video?.codec ?? null;
    if (codec !== this.videoCodec) {
      this.videoCodec = codec;
      console.info(codec ? `[call] screen: sending ${codec} video` : '[call] screen: sending images');
      this.sender?.videoChanged();
    }
    if (this.run.demand({ preview: this.shows('local'), send: wanted, video })) this.sender?.dropNative();
    if (this.nativeRelay || wanted === this.wanted) return false;
    this.wanted = wanted;
    console.info(wanted ? '[call] screen: sending video' : '[call] screen: nobody is watching, not sending video');
    if (wanted) this.sender?.announce();
    return wanted;
  }

  private watched(peer: string, payload: unknown): void {
    if (!payload || typeof payload !== 'object' || !('on' in payload) || typeof payload.on !== 'boolean') return;
    const started = this.audience.note(peer, payload.on, this.now(), readCodecs('codecs' in payload ? payload.codecs : undefined));
    if (!this.sharing || this.nativeRelay) return;
    const sent = this.followAudience();
    // 見始めた相手には、すぐ 1 枚送る（他の人が見ていても、静止した画面は次の再送まで届かない）
    if (started && !sent) this.sender?.announce();
  }

  /** CallStore.refresh が、同じ通話の一時的な回復と実際の退出を区別した後に呼ぶ。 */
  onCallChange(): void {
    if (this.disposed) return;
    const call = this.deps.call;
    const changedPeer = this.wasJoined && call.joined && this.peer !== '' && call.myPeer !== '' && this.peer !== call.myPeer;
    if (!call.joined || changedPeer) {
      this.stop();
      this.receiver.clear();
      this.closeViewer();
    }
    if (!call.joined) {
      this.wasJoined = false;
      this.wasListed = false;
      this.peer = '';
      this.knownPeers.clear();
      this.knownSharers.clear();
      this.audience.reset();
      this.stopWatch();
      // The probes can fail on a busy device, so the next call tries again
      if (this.probedNothing) { this.probedNothing = false; this.decodable = null; }
      if (this.webCodecs.length === 0) this.encodersProbed = null;
      return;
    }
    this.probe();
    this.receiver.sync();
    this.fixSelection();
    if (!this.watchTimer) this.watchTimer = setInterval(() => this.watch(), 1000);
    if (call.listed && (!this.wasJoined || !this.wasListed || changedPeer)) {
      this.query();
      this.queryRetries = 2;
      // つなぎ直した直後は、相手の合図を忘れて送る。自分の合図もすぐ送り直す
      this.audience.reset();
      this.signal.reset();
    }
    const peers = new Set(call.participants.filter((p) => !p.self).map((p) => p.peer));
    this.audience.retain(peers);
    if ([...peers].some((peer) => !this.knownPeers.has(peer))) this.announce();
    this.knownPeers = peers;
    this.wasJoined = true;
    this.wasListed = call.listed;
    if (call.myPeer) this.peer = call.myPeer;
    this.reportSoon();
  }

  onEvent(name: string, event: { peer: string; userId: string; payload: unknown }): void {
    if (this.disposed || !this.deps.call.joined) return;
    const fromMember = () => this.deps.call.participants.some((p) => !p.self && p.peer === event.peer && p.userId === event.userId);
    if (name === SCREEN_QUERY) {
      if (fromMember()) this.announce();
    } else if (name === SCREEN_WATCH) {
      if (fromMember()) this.watched(event.peer, event.payload);
    } else if (name === SCREEN_KEY) {
      const to = (event.payload as { to?: unknown } | null)?.to;
      if (fromMember() && this.sharing && to === this.deps.call.myPeer) this.sender?.requestKey();
    } else {
      this.receiver.event(name, event);
      // 新しい共有者は映像の列が出てから。続きは相手の生存通知に合わせても伝える（画面の裏ではタイマーが大きく間引かれる）
      if (this.sharers.some((s) => !this.knownSharers.has(s.peer))) this.reportSoon();
      else if (name === SCREEN_STATE) this.report();
    }
    this.fixSelection();
  }

  private watch(): void {
    if (!this.deps.call.joined) { this.onCallChange(); return; }
    this.receiver.expire();
    this.receiver.tick();
    this.fixSelection();
    if (this.queryRetries > 0 && this.deps.call.listed) { this.query(); --this.queryRetries; }
    if (this.sharing && !this.nativeRelay && this.now() - this.lastHeartbeat >= 3000) { this.sendState(true); this.lastHeartbeat = this.now(); }
    this.report();
    // 見ているのに画像が届かない共有者は、問い合わせて再送してもらう（取りこぼし・一覧から外れて戻った）
    if (this.shows('remote') && this.receiver.missing()) this.send(SCREEN_QUERY, {});
  }
  private stopWatch(): void {
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.queryRetries = 0;
  }

  /** 見られる映像か（相手の共有、または自分の共有 LOCAL_VIEW） */
  private hasView(peer: string | null): boolean {
    return peer === LOCAL_VIEW ? this.sharing : this.sharers.some((s) => s.peer === peer);
  }
  openViewer(peer?: string): void {
    if (peer && this.hasView(peer)) this.selectedPeer = peer;
    this.fixSelection();
    this.viewerOpen = this.selectedPeer !== null;
  }
  closeViewer(): void { this.viewerOpen = false; }
  selectPeer(peer: string): void { if (this.hasView(peer)) this.selectedPeer = peer; }
  private fixSelection(): void {
    if (!this.hasView(this.selectedPeer)) this.selectedPeer = this.sharers[0]?.peer ?? null;
    if (!this.selectedPeer) this.closeViewer();
  }

  dispose(): void {
    this.stop();
    this.disposed = true;
    this.stopWatch();
    if (this.reportTimer !== null) clearTimeout(this.reportTimer);
    this.reportTimer = null;
    globalThis.document?.removeEventListener('visibilitychange', this.onVisibility);
    this.unwatchWindow();
    this.videos.clear();
    this.receiver.clear();
    this.closeViewer();
  }
}
