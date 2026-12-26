// The parts of a video that are enough to draw its first frame, read through Range requests. For MP4 and MOV the index
// (`moov`, at the start or at the end of the file) says where the first samples are, so only that much is read. For
// other containers the start of the file is read, more of it when a shorter start cannot be drawn.

/** Video samples (frames) read for the first attempt and for the second one: a decoder may hold the first back */
const SAMPLES = [6, 60];
/** Read before anything is known. An MP4 with its index at the start often has all of it here */
const FIRST_READ = 64 * 1024;
/** How much of a file without a usable index is read, step by step */
const STEPS = [256 * 1024, 1024 * 1024, 4 * 1024 * 1024];

export type Reader = {
  size: number;
  /** `length` bytes from `offset` (shorter at the end of the file) */
  read(offset: number, length: number): Promise<Uint8Array>;
};

/** More would have to be read than one thumbnail is worth */
export class OverBudget extends Error {}

/** Reads `url` with Range requests, at most `budget` bytes in all */
export function urlReader(url: string, size: number, budget: number, signal?: AbortSignal): Reader {
  let spent = 0;
  return {
    size,
    async read(offset, length) {
      const want = Math.max(0, Math.min(length, size - offset));
      if (want === 0) return new Uint8Array(0);
      if (spent + want > budget) throw new OverBudget();
      spent += want;
      const res = await fetch(url, { headers: { Range: `bytes=${offset}-${offset + want - 1}` }, signal, cache: 'no-store' });
      if (res.status === 206) return new Uint8Array(await res.arrayBuffer()).subarray(0, want);
      // A server that ignores Range answers with the whole file: only its start can be taken from that
      if (!res.ok || !res.body || offset > 0) {
        void res.body?.cancel();
        throw new Error(`cannot read the video: ${res.status}`);
      }
      const out = new Uint8Array(want);
      let got = 0;
      const stream = res.body.getReader();
      while (got < want) {
        const { value, done } = await stream.read();
        if (done) break;
        const part = value.subarray(0, want - got);
        out.set(part, got);
        got += part.length;
      }
      void stream.cancel();
      return out.subarray(0, got);
    },
  };
}

/** The start of the file, read further only for what is not held yet */
function startOf(r: Reader) {
  let held = new Uint8Array(0);
  return {
    get length() {
      return held.length;
    },
    async upTo(length: number): Promise<Uint8Array> {
      const want = Math.min(length, r.size);
      if (want > held.length) {
        const more = await r.read(held.length, want - held.length);
        const next = new Uint8Array(held.length + more.length);
        next.set(held);
        next.set(more, held.length);
        held = next;
      }
      return held.subarray(0, want);
    },
  };
}

const view = (b: Uint8Array): DataView => new DataView(b.buffer, b.byteOffset, b.byteLength);
const ascii = (b: Uint8Array, at: number): string => String.fromCharCode(...b.subarray(at, at + 4));

type Box = { type: string; at: number; body: number; end: number };

/** The box whose first bytes are `h`, at `at` of a file (or of a box) ending at `end` */
function boxAt(h: Uint8Array, at: number, end: number): Box | null {
  if (h.length < 8) return null;
  let size = view(h).getUint32(0);
  let header = 8;
  if (size === 1) {
    if (h.length < 16) return null;
    size = Number(view(h).getBigUint64(8));
    header = 16;
  } else if (size === 0) size = end - at;
  return size < header ? null : { type: ascii(h, 4), at, body: at + header, end: at + size };
}

/** The boxes in `b` between `from` and `to` (those that fit) */
function boxes(b: Uint8Array, from: number, to: number): Box[] {
  const out: Box[] = [];
  for (let at = from; at + 8 <= to; ) {
    const box = boxAt(b.subarray(at, Math.min(at + 16, to)), at, to);
    if (!box || box.end > to) break;
    out.push(box);
    at = box.end;
  }
  return out;
}

const child = (b: Uint8Array, box: Box | undefined, type: string): Box | undefined =>
  box && boxes(b, box.body, box.end).find((c) => c.type === type);

/**
 * Where the first `count` samples of the video track end in the file. null when there is no video track, 0 when the
 * index does not list the samples (a fragmented file) or cannot be read
 */
export function samplesEnd(moov: Uint8Array, count: number): number | null {
  const root = boxAt(moov.subarray(0, 16), 0, moov.length);
  if (!root) return 0;
  const track = boxes(moov, root.body, root.end).find((t) => {
    if (t.type !== 'trak') return false;
    const hdlr = child(moov, child(moov, t, 'mdia'), 'hdlr');
    return !!hdlr && ascii(moov, hdlr.body + 8) === 'vide';
  });
  if (!track) return null;
  const stbl = child(moov, child(moov, child(moov, track, 'mdia'), 'minf'), 'stbl');
  const stsz = child(moov, stbl, 'stsz');
  const stsc = child(moov, stbl, 'stsc');
  const offsets = child(moov, stbl, 'stco') ?? child(moov, stbl, 'co64');
  if (!stsz || !stsc || !offsets) return 0;
  try {
    const v = view(moov);
    const uniform = v.getUint32(stsz.body + 4);
    const total = v.getUint32(stsz.body + 8);
    const chunks = v.getUint32(offsets.body + 4);
    const runs = v.getUint32(stsc.body + 4);
    const wide = offsets.type === 'co64';
    let end = 0;
    let sample = 0;
    let run = 0;
    for (let chunk = 0; chunk < chunks && sample < Math.min(count, total); chunk++) {
      // stsc: runs of chunks holding the same number of samples, each from its first chunk (counted from 1)
      while (run + 1 < runs && v.getUint32(stsc.body + 8 + (run + 1) * 12) <= chunk + 1) run++;
      const inChunk = v.getUint32(stsc.body + 8 + run * 12 + 4);
      let at = wide ? Number(v.getBigUint64(offsets.body + 8 + chunk * 8)) : v.getUint32(offsets.body + 8 + chunk * 4);
      for (let i = 0; i < inChunk && sample < Math.min(count, total); i++, sample++) {
        at += uniform || v.getUint32(stsz.body + 12 + sample * 4);
        end = Math.max(end, at);
      }
    }
    return end;
  } catch {
    return 0;
  }
}

/** Adds `by` to every sample offset (stco, co64) in the boxes of `moov` between `from` and `to` */
function shiftOffsets(moov: Uint8Array, from: number, to: number, by: number): void {
  for (const box of boxes(moov, from, to)) {
    if (['trak', 'mdia', 'minf', 'stbl'].includes(box.type)) shiftOffsets(moov, box.body, box.end, by);
    else if (box.type === 'stco' || box.type === 'co64') {
      const v = view(moov);
      const width = box.type === 'co64' ? 8 : 4;
      const count = Math.min(v.getUint32(box.body + 4), Math.floor((box.end - box.body - 8) / width));
      for (let i = 0, p = box.body + 8; i < count; i++, p += width) {
        if (width === 8) v.setBigUint64(p, v.getBigUint64(p) + BigInt(by));
        else v.setUint32(p, v.getUint32(p) + by);
      }
    }
  }
}

/** MP4, MOV and their relatives: a chain of top-level boxes */
const FIRST_BOXES = ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'];

/** The start of a file without a usable index, longer at each step */
async function* steps(r: Reader, start: ReturnType<typeof startOf>, from = 0): AsyncGenerator<Uint8Array[]> {
  for (const step of STEPS) {
    const length = from + step;
    yield [await start.upTo(length)];
    if (length >= r.size) return;
  }
}

/**
 * Each value, put together, is a video to draw the first frame from: the next one is asked for when the one before
 * could not be drawn. Nothing is yielded when the file cannot have a picture (sound only, an MP4 without an index)
 */
export async function* videoParts(r: Reader): AsyncGenerator<Uint8Array[]> {
  const start = startOf(r);
  const head = await start.upTo(FIRST_READ);
  if (head.length < 8 || !FIRST_BOXES.includes(ascii(head, 4))) {
    yield* steps(r, start);
    return;
  }

  let ftyp = 0;
  let moov: Box | undefined;
  for (let at = 0, i = 0; i < 64 && at + 8 <= r.size && !moov; i++) {
    const header = at + 16 <= start.length ? (await start.upTo(at + 16)).subarray(at) : await r.read(at, 16);
    const box = boxAt(header, at, r.size);
    if (!box) break;
    if (at === 0 && box.type === 'ftyp') ftyp = box.end;
    if (box.type === 'moov') moov = box;
    at = box.end;
  }
  if (!moov || moov.end > r.size) return;
  const size = moov.end - moov.at;
  // An index that starts within what is held is read on to its end; one further on is read by itself
  const index =
    moov.at < start.length ? (await start.upTo(moov.end)).slice(moov.at) : (await r.read(moov.at, size)).slice();
  if (index.length < size) return;

  let moved: Uint8Array | null = null;
  let last = 0;
  for (const count of SAMPLES) {
    const end = samplesEnd(index, count);
    if (end === null) return;
    if (end === 0) {
      // The samples are in fragments after the index
      if (moov.at < FIRST_READ) yield* steps(r, start, moov.end);
      return;
    }
    if (end === last) return;
    last = end;
    // The index is among what is read anyway: the start of the file as it is
    if (moov.end <= Math.max(end, start.length)) {
      yield [await start.upTo(Math.max(end, moov.end))];
      continue;
    }
    // The index is further on: it goes before the samples (as in a "faststart" file), and the samples move by its size
    if (!moved) {
      moved = index.slice();
      shiftOffsets(moved, boxAt(moved.subarray(0, 16), 0, size)!.body, size, size);
    }
    const data = await start.upTo(end);
    yield [data.subarray(0, ftyp), moved, data.subarray(ftyp)];
  }
}
