import { rms } from './pure';

/**
 * Compares two ways of taking the same microphone: the one in use, and one opened later. Each of them gives the same
 * samples, only at different times, so finding a piece of one in the other tells how far behind the one in use is.
 */
export class MicLag {
  private key: Float32Array | null = null;
  private keyAt = 0;
  private freshCount = 0;
  private usedCount = 0;
  /** Where the key started in the way in use */
  private foundAt: number | null = null;
  /** The end of the way in use, as the key can lie across two chunks */
  private tail = new Float32Array(0);
  private readonly loudEnd: number[];

  /** `levels`: the RMS above which a chunk is not quiet, for each meaning of quiet the caller has */
  constructor(private readonly levels: readonly number[]) {
    this.loudEnd = levels.map(() => 0);
  }

  pushFresh(chunk: Float32Array): void {
    // Digital silence is found anywhere, so it says nothing about the position
    if (!this.key && chunk.some((v) => v !== 0)) {
      this.key = chunk;
      this.keyAt = this.freshCount;
    }
    this.freshCount += chunk.length;
    const level = rms(chunk);
    this.levels.forEach((limit, i) => {
      if (level > limit) this.loudEnd[i] = this.freshCount;
    });
  }

  pushUsed(chunk: Float32Array): void {
    if (this.key && this.foundAt === null) this.find(this.key, chunk);
    this.usedCount += chunk.length;
  }

  private find(key: Float32Array, chunk: Float32Array): void {
    const seen = new Float32Array(this.tail.length + chunk.length);
    seen.set(this.tail);
    seen.set(chunk, this.tail.length);
    for (let at = 0; at + key.length <= seen.length; at++) {
      let n = 0;
      while (n < key.length && seen[at + n] === key[n]) n++;
      if (n === key.length) {
        this.foundAt = this.usedCount - this.tail.length + at;
        return;
      }
    }
    this.tail = seen.slice(Math.max(0, seen.length - key.length + 1));
  }

  /** How many samples the way in use is behind, which is what moving to the other one now would skip. null: not known yet */
  get samples(): number | null {
    return this.foundAt === null ? null : this.freshCount - this.keyAt - (this.usedCount - this.foundAt);
  }

  /** Whether what would be skipped, and the `before` samples ahead of it, are at most `levels[i]` */
  quiet(i: number, before: number): boolean {
    const skip = this.samples;
    return skip !== null && this.freshCount - this.loudEnd[i] >= skip + before;
  }
}

/** The end of `from` fading into the end of `to`, as the jump between them is heard as a click otherwise */
export function crossfade(from: Float32Array, to: Float32Array): Float32Array {
  const out = to.slice();
  const n = Math.min(from.length, to.length);
  for (let i = 0; i < n; i++) {
    const w = (i + 1) / n;
    const at = to.length - n + i;
    out[at] = from[from.length - n + i] * (1 - w) + to[at] * w;
  }
  return out;
}
