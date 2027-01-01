import { errorForLog } from '../logSafe';
import { crossfade, lagBetween, quiet } from './micLag';
import { MicTap, QUANTUM } from './micTap';
import { RELAY_FRAME, RELAY_RATE, RELAY_SILENCE, SPEAK_THRESHOLD } from './pure';

// WebKitGTK passes a microphone to WebAudio through a queue without a limit (GstAdapter in
// AudioSourceProviderGStreamer.cpp). What gets into it is never skipped, so the microphone falls further behind for the
// whole call, for two reasons:
// - when the audio thread cannot take the lock, it leaves 128 samples behind (https://bugs.webkit.org/show_bug.cgi?id=328206,
//   fixed in 2.54.2)
// - the microphone's clock is faster than the output's. This is in the newer versions too
// Only a new MediaStreamAudioSourceNode has an empty queue, so the microphone is moved to a new one now and then.

/** What is sent at once (ms). Also the delay that is accepted, as a choice: getting rid of less is not worth a jump */
const FRAME_MS = (RELAY_FRAME / RELAY_RATE) * 1000;
/** The fastest growth measured with WebKitGTK 2.52.6: 225 ms in 120 s, with no difference between the clocks */
const GROWTH_MS_PER_S = 225 / 120;
/** The time in which the delay grows by what is accepted, at the fastest (26.7 s) */
export const REFRESH_MS = (FRAME_MS / GROWTH_MS_PER_S) * 1000;

export type MicWay = { readonly ctx: AudioContext; readonly gain: GainNode; readonly analyser: AnalyserNode };

export type LinuxMicHost = {
  makeContext(): AudioContext;
  now(): number;
  volume(): number;
  onChunk(chunk: Float32Array): void;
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

  read(): Float32Array[] {
    return this.tap?.read() ?? [];
  }

  get recent(): Float32Array {
    return this.tap?.recent ?? new Float32Array(QUANTUM);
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
  /**
   * The others have heard nothing of the way in use since the call began or since it was muted, so all it holds can go.
   * It must go, too: WebKitGTK 2.52.6 gives 44.1 kHz silence for a muted track, and a way that gets this first takes
   * everything after it for 44.1 kHz. The voice is then low and slow, and falls behind by 80 ms each second.
   */
  private unheard = true;
  /** When the way in use was last opened or compared with a new one */
  private checkedAt: number;
  private next: { way: Way; lag: number | null; reason: string; openedAt: number; overdue: boolean } | null = null;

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
    const next = this.next;
    next?.way.read();
    const chunks = way.read();
    // Microphones with a noise gate give digital silence in a pause, where the last known lag still holds
    if (next) next.lag = lagBetween(way.recent, next.way.recent) ?? next.lag;
    chunks.forEach((chunk, i) => {
      // Sending a chunk can end the call
      if (this.stopped) return;
      if (i < chunks.length - 1) this.h.onChunk(chunk);
      else this.sendOrMove(chunk);
    });
  }

  /** `chunk`: the last one read from the way in use, so that only what it has not given yet counts as its delay */
  private sendOrMove(chunk: Float32Array): void {
    const next = this.next;
    if (!next) {
      this.h.onChunk(chunk);
      return;
    }
    const { lag } = next;
    const fresh = next.way.recent;
    // Only a way that works as it should gives the same samples as the new one
    if (lag !== null) this.unheard = false;
    if (this.unheard) {
      if (fresh.every((v) => v === 0)) {
        this.h.onChunk(chunk);
        return;
      }
    } else if (lag === null) {
      // What is skipped is not known, so only while nobody has been speaking for as long as the two can tell
      const silent = [this.used.recent, fresh].every((s) => quiet(s, s.length, SPEAK_THRESHOLD));
      if (!next.overdue || !silent) {
        this.h.onChunk(chunk);
        return;
      }
    } else {
      const worthIt = this.ms(lag) >= FRAME_MS;
      const skipsOnly = (limit: number) => quiet(fresh, lag + chunk.length, limit);
      // In a noisy place the sound never stops, so the gaps between words are used too. Less than a frame is not worth a
      // jump in the noise
      const pause = skipsOnly(RELAY_SILENCE) || (worthIt && skipsOnly(SPEAK_THRESHOLD));
      // With nothing to skip, the new way is no faster, and moving to it would send the same sound twice
      if (lag <= 0 || !(pause || next.overdue)) {
        if (!worthIt) this.drop();
        this.h.onChunk(chunk);
        return;
      }
    }
    const old = this.used;
    this.used = next.way;
    this.next = null;
    this.unheard = false;
    this.checkedAt = this.h.now();
    old.close();
    const less = lag === null ? 'the delay was not compared' : `${this.ms(lag).toFixed(0)}ms less delay`;
    console.info(`[call] microphone reopened (${next.reason}${next.overdue ? ', overdue' : ''}): ${less}`);
    this.h.onWay(this.used);
    this.h.onChunk(crossfade(chunk, fresh.slice(-chunk.length)));
  }

  private ms(samples: number): number {
    return (samples / this.used.ctx.sampleRate) * 1000;
  }

  /** Opens a new way. The one in use goes on until the new one can take over */
  refresh(reason: string): void {
    if (this.next || this.stopped || !this.capturing || !this.enabled || this.source.readyState !== 'live') return;
    this.checkedAt = this.h.now();
    try {
      const way = new Way(this.source, this.h, this.enabled);
      this.next = { way, lag: null, reason, openedAt: this.checkedAt, overdue: false };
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
    if (now - next.openedAt < REFRESH_MS || next.overdue) return;
    // No pause in all this time. The delay stays for the rest of the call, while the jump is heard once.
    // Without a lag although there is sound, either the delay is longer than the 683 ms that are compared, or PipeWire does
    // not run at 48 kHz, where each way is resampled on its own and no sample is the same
    if (next.lag !== null || next.way.recent.some((v) => v !== 0)) {
      next.overdue = true;
      return;
    }
    console.warn('[call] could not compare the microphone with a new one');
    this.drop();
    this.checkedAt = now;
    // A microphone with a noise gate is silent until the first word, and a new way has to be there by then
    if (this.unheard) this.refresh('silence');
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
    else {
      this.unheard = true;
      this.drop();
    }
  }

  stop(): void {
    this.stopped = true;
    this.drop();
    this.used.close();
  }
}
