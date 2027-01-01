import { errorForLog } from '../logSafe';
import { MicLag, crossfade } from './micLag';
import { MicTap } from './micTap';
import { RELAY_FRAME, RELAY_RATE, RELAY_SILENCE, SPEAK_THRESHOLD } from './pure';

// WebKitGTK passes a microphone to WebAudio through a queue without a limit (GstAdapter in
// AudioSourceProviderGStreamer.cpp). What gets into it is never skipped, so the microphone falls further behind for the
// whole call, for two reasons:
// - when the audio thread cannot take the lock, it leaves 128 samples behind (https://bugs.webkit.org/show_bug.cgi?id=328206,
//   fixed in 2.54.2)
// - the microphone's clock is faster than the output's. This is in the newer versions too
// Only a new MediaStreamAudioSourceNode has an empty queue, so the microphone is moved to a new one now and then.

/** What is sent at once (ms). The delay as the others hear it changes in these steps */
const FRAME_MS = (RELAY_FRAME / RELAY_RATE) * 1000;
/** The fastest growth measured with WebKitGTK 2.52.6: 225 ms in 120 s, with no difference between the clocks */
const GROWTH_MS_PER_S = 225 / 120;
/** The time in which the delay grows by one frame at most (26.7 s), so that looking less often would let more build up */
export const REFRESH_MS = (FRAME_MS / GROWTH_MS_PER_S) * 1000;

/** The levels of MicLag: nothing of it would be sent / nobody is speaking */
const LEVELS = [RELAY_SILENCE, SPEAK_THRESHOLD] as const;
const UNSENT = 0;
const NOT_SPEAKING = 1;

export type MicWay = { readonly ctx: AudioContext; readonly gain: GainNode; readonly analyser: AnalyserNode };

export type LinuxMicHost = {
  makeContext(): AudioContext;
  now(): number;
  volume(): number;
  onChunk(chunk: Float32Array, at: number): void;
  /** The microphone now comes through `way`. Called before its first chunk */
  onWay(way: MicWay): void;
};

/**
 * One way from the microphone to the page. It has an AudioContext of its own, as WebKitGTK keeps a source node's pipeline
 * (about 5 threads) until the context closes, and a track of its own, as the nodes of one track share the queue.
 */
class Way implements MicWay {
  readonly ctx: AudioContext;
  readonly gain: GainNode;
  readonly analyser: AnalyserNode;
  private readonly track: MediaStreamTrack;
  private tap: MicTap | null = null;

  constructor(source: MediaStreamTrack, h: LinuxMicHost, enabled: boolean) {
    this.track = source.clone();
    let ctx: AudioContext | null = null;
    try {
      this.track.enabled = enabled;
      ctx = h.makeContext();
      this.ctx = ctx;
      this.gain = ctx.createGain();
      this.gain.gain.value = h.volume();
      this.analyser = ctx.createAnalyser();
      ctx.createMediaStreamSource(new MediaStream([this.track])).connect(this.gain);
      this.gain.connect(this.analyser);
    } catch (e) {
      this.track.stop();
      void ctx?.close().catch(() => {});
      throw e;
    }
    ctx.onstatechange = () => {
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    };
    void ctx.resume().catch(() => {});
  }

  set enabled(on: boolean) {
    this.track.enabled = on;
  }

  start(onClock: () => void): void {
    this.tap ??= new MicTap(this.ctx, this.gain, onClock);
  }

  read(): { chunks: Float32Array[]; lost: boolean } {
    return this.tap?.read() ?? { chunks: [], lost: false };
  }

  close(): void {
    try {
      this.tap?.stop();
    } catch {
      // Already disconnected
    }
    this.track.stop();
    this.ctx.onstatechange = null;
    void this.ctx.close().catch(() => {});
  }
}

/** The microphone of a call on Linux. Keeps its delay from growing by moving to a new way while nothing is lost by it */
export class LinuxMic {
  private used: Way;
  private capturing = false;
  private stopped = false;
  private enabled: boolean;
  /** When the way in use was last opened or compared with a new one */
  private checkedAt: number;
  private next: { way: Way; lag: MicLag; last: Float32Array | null; reason: string; openedAt: number; force: boolean } | null = null;

  constructor(private readonly source: MediaStreamTrack, private readonly h: LinuxMicHost) {
    this.enabled = source.enabled;
    this.used = new Way(source, h, this.enabled);
    this.checkedAt = h.now();
    h.onWay(this.used);
  }

  get way(): MicWay {
    return this.used;
  }

  startCapture(): void {
    if (this.capturing || this.stopped) return;
    this.capturing = true;
    this.listen(this.used);
    this.refresh('start');
  }

  private listen(way: Way): void {
    way.start(() => {
      if (way === this.used) this.onClock();
    });
  }

  private onClock(): void {
    const way = this.used;
    // Both are read at the same moment, as the time between two reads would look like a delay
    const fresh = this.next?.way.read();
    const { chunks, lost } = way.read();
    // The positions in the two ways can no longer be told from how much came
    if (lost || fresh?.lost) this.drop();
    for (const chunk of fresh?.chunks ?? []) {
      this.next?.lag.pushFresh(chunk);
      if (this.next) this.next.last = chunk;
    }
    for (const chunk of chunks) {
      // The rest of it comes before what the new way has already given
      if (way !== this.used || this.stopped) return;
      this.onUsed(chunk, way.ctx.currentTime);
    }
  }

  private onUsed(chunk: Float32Array, at: number): void {
    const next = this.next;
    next?.lag.pushUsed(chunk);
    const skipped = next?.lag.samples ?? null;
    if (!next?.last || skipped === null) {
      this.h.onChunk(chunk, at);
      return;
    }
    // With nothing to skip, the new way is no faster, and moving to it would send the same sound twice
    const faster = skipped > 0;
    const worthIt = (skipped / this.used.ctx.sampleRate) * 1000 >= FRAME_MS;
    // In a noisy place the sound never stops, so the gaps between words are used too. Less than a frame is not worth a
    // jump in the noise
    const quiet = next.lag.quiet(UNSENT, chunk.length) || (worthIt && next.lag.quiet(NOT_SPEAKING, chunk.length));
    if (!faster || !(quiet || next.force)) {
      if (!worthIt) this.drop();
      this.h.onChunk(chunk, at);
      return;
    }
    const old = this.used;
    this.used = next.way;
    this.next = null;
    this.checkedAt = this.h.now();
    old.close();
    console.info(`[call] microphone reopened (${next.reason}${next.force ? ', without a pause' : ''}): ${((skipped / this.used.ctx.sampleRate) * 1000).toFixed(0)}ms less delay`);
    this.h.onWay(this.used);
    this.h.onChunk(crossfade(chunk, next.last), this.used.ctx.currentTime);
  }

  /** Opens a new way. The one in use goes on until the new one can take over */
  refresh(reason: string): void {
    if (this.next || this.stopped || !this.capturing || !this.enabled || this.source.readyState !== 'live') return;
    this.checkedAt = this.h.now();
    try {
      const way = new Way(this.source, this.h, this.enabled);
      this.next = { way, lag: new MicLag(LEVELS), last: null, reason, openedAt: this.checkedAt, force: false };
      this.listen(way);
    } catch (e) {
      console.warn('[call] could not reopen the microphone, so the delay may grow', errorForLog(e));
    }
  }

  private drop(): void {
    this.next?.way.close();
    this.next = null;
  }

  tick(now: number): void {
    const next = this.next;
    if (!next) {
      if (now - this.checkedAt >= REFRESH_MS) this.refresh('interval');
      return;
    }
    if (now - next.openedAt < REFRESH_MS || next.force) return;
    if (next.lag.samples !== null) {
      // No pause in all this time. The delay stays for the rest of the call, while the jump is heard once
      next.force = true;
      return;
    }
    console.warn('[call] could not compare the microphone with a new one');
    this.drop();
    this.checkedAt = now;
  }

  setVolume(volume: number): void {
    this.used.gain.gain.value = volume;
    if (this.next) this.next.way.gain.gain.value = volume;
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    this.enabled = on;
    this.used.enabled = on;
    if (on) this.refresh('unmute');
    else this.drop();
  }

  stop(): void {
    this.stopped = true;
    this.drop();
    this.used.close();
  }
}
