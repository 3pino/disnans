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
  /**
   * What the way in use gave and the key was not yet looked for in. All of it is kept until there is a key, as the new way
   * can be the later one of the two
   */
  private seen: Float32Array[] = [];
  private seenLength = 0;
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
      this.find(chunk);
    }
    this.freshCount += chunk.length;
    const level = rms(chunk);
    this.levels.forEach((limit, i) => {
      if (level > limit) this.loudEnd[i] = this.freshCount;
    });
  }

  pushUsed(chunk: Float32Array): void {
    this.usedCount += chunk.length;
    if (this.foundAt !== null) return;
    this.seen.push(chunk);
    this.seenLength += chunk.length;
    if (this.key) this.find(this.key);
  }

  private find(key: Float32Array): void {
    const seen = new Float32Array(this.seenLength);
    let end = 0;
    for (const chunk of this.seen) {
      seen.set(chunk, end);
      end += chunk.length;
    }
    for (let at = 0; at + key.length <= seen.length; at++) {
      let n = 0;
      while (n < key.length && seen[at + n] === key[n]) n++;
      if (n === key.length) {
        this.foundAt = this.usedCount - seen.length + at;
        this.keep([]);
        return;
      }
    }
    // The key can lie across the next chunk
    this.keep([seen.slice(Math.max(0, seen.length - key.length + 1))]);
  }

  private keep(seen: Float32Array[]): void {
    this.seen = seen;
    this.seenLength = seen.reduce((n, c) => n + c.length, 0);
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
