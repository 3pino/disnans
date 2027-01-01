// Takes the sound out of an AudioContext without an AudioWorklet. WebKitGTK 2.52.6 often keeps the thread of a worklet and
// about 2 MB after its AudioContext is closed and collected, which adds up when the microphone is reopened many times.
//
// A ScriptProcessorNode leaves nothing behind, but loses sound while the page is busy for longer than its buffer. So it
// only tells when to look, and the samples come from an AnalyserNode, which holds the last 32768 of them (683 ms).

/** Web Audio works in steps of this many samples */
export const QUANTUM = 128;
/** The largest fftSize there is */
const HISTORY = 32768;
/** 21 ms at 48 kHz: more than twice for each frame that is sent (50 ms) */
const CLOCK = 1024;

export class MicTap {
  private readonly history: AnalyserNode;
  private readonly clock: ScriptProcessorNode;
  private readonly sink: GainNode;
  private readonly window = new Float32Array(HISTORY);
  /** The position in the AudioContext up to which the sound was taken, and the last samples before it */
  private taken: number | null = null;
  private tail = new Float32Array(QUANTUM);

  /** `onClock`: there is something to read() */
  constructor(private readonly ctx: AudioContext, private readonly src: AudioNode, onClock: () => void) {
    this.history = ctx.createAnalyser();
    this.history.fftSize = HISTORY;
    this.clock = ctx.createScriptProcessor(CLOCK, 1, 1);
    this.clock.onaudioprocess = onClock;
    // Nodes only run when they lead to the output
    this.sink = ctx.createGain();
    this.sink.gain.value = 0;
    src.connect(this.history);
    this.history.connect(this.clock);
    this.clock.connect(this.sink);
    this.sink.connect(ctx.destination);
  }

  private frame(): number {
    return Math.round(this.ctx.currentTime * this.ctx.sampleRate);
  }

  /** The last 683 ms up to the last read() */
  get recent(): Float32Array {
    return this.window;
  }

  /** What came since the last time, in pieces of QUANTUM. When the page was busy for longer than the history: what is left */
  read(): Float32Array[] {
    // The audio thread goes on meanwhile, and writes the samples before it moves the time
    const from = this.frame();
    this.history.getFloatTimeDomainData(this.window);
    const to = this.frame() + QUANTUM;
    const taken = this.taken;
    if (taken === null) {
      this.takeUntil(from);
      return [];
    }
    for (let end = from; end <= to; end += QUANTUM) {
      if (end >= taken && this.follows(end - taken)) return this.take(end, end - taken);
    }
    const lost = from - taken - HISTORY;
    if (lost > 0) console.warn(`[call] the page was busy for too long, so ${((lost / this.ctx.sampleRate) * 1000).toFixed(0)}ms of the microphone is lost`);
    return this.take(from, Math.min(Math.max(from - taken, 0), HISTORY));
  }

  /** Whether the last `n` samples come right after what was taken */
  private follows(n: number): boolean {
    const at = HISTORY - n - QUANTUM;
    return at >= 0 && this.tail.every((v, i) => this.window[at + i] === v);
  }

  private take(end: number, n: number): Float32Array[] {
    const chunks: Float32Array[] = [];
    for (let at = HISTORY - n; at < HISTORY; at += QUANTUM) chunks.push(this.window.slice(at, at + QUANTUM));
    this.takeUntil(end);
    return chunks;
  }

  private takeUntil(end: number): void {
    this.taken = end;
    this.tail = this.window.slice(HISTORY - QUANTUM);
  }

  stop(): void {
    this.clock.onaudioprocess = null;
    for (const node of [this.src, this.history, this.clock, this.sink]) node.disconnect();
  }
}
