import { rms } from './pure';
import { QUANTUM } from './micTap';

// Compares two ways of taking the same microphone: the one in use, and one opened later. Each of them gives the same
// samples, only at different times, so finding the newest piece of one in the other tells how far apart they are.
// Counting the samples instead goes wrong, as WebKitGTK puts 128 zeros in between when its audio thread misses a lock.

/** How many samples there are after the newest copy of the end of `from` in `to`. null: it is not there */
function after(from: Float32Array, to: Float32Array): number | null {
  const piece = from.subarray(from.length - QUANTUM);
  // Digital silence is found anywhere, so it says nothing about the position
  if (piece.every((v) => v === 0)) return null;
  for (let at = to.length - QUANTUM; at >= 0; at--) {
    let n = 0;
    while (n < QUANTUM && to[at + n] === piece[n]) n++;
    if (n === QUANTUM) return to.length - QUANTUM - at;
  }
  return null;
}

/**
 * How many samples the way in use is behind the new one, which is what moving to the new one would skip. Negative: it is
 * ahead. null: it cannot be told from what the two gave last
 */
export function lagBetween(used: Float32Array, fresh: Float32Array): number | null {
  const behind = after(used, fresh);
  if (behind !== null) return behind;
  const ahead = after(fresh, used);
  return ahead === null ? null : -ahead;
}

/** Whether the last `n` samples are at most `limit` (RMS) all the way */
export function quiet(sound: Float32Array, n: number, limit: number): boolean {
  const start = sound.length - n;
  if (start < 0) return false;
  for (let end = sound.length; end > start; end -= QUANTUM) {
    if (rms(sound.subarray(Math.max(start, end - QUANTUM), end)) > limit) return false;
  }
  return true;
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
