import { describe, expect, it } from 'vitest';
import { OverBudget, samplesEnd, urlReader, videoParts, type Reader } from './videoParts';

type Part = number[] | Uint8Array | string;
function cat(...parts: Part[]): Uint8Array {
  const bytes = parts.map((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p));
  const out = new Uint8Array(bytes.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of bytes) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}
const be32 = (n: number): number[] => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const be64 = (n: number): number[] => [...be32(Math.floor(n / 2 ** 32)), ...be32(n % 2 ** 32)];
const box = (type: string, ...body: Part[]): Uint8Array => {
  const b = cat(...body);
  return cat(be32(8 + b.length), type, b);
};
const ftyp = box('ftyp', 'isom', be32(0));
const mdat = (bytes: number): Uint8Array => box('mdat', new Uint8Array(bytes).fill(7));

type Track = { handler: string; sizes: number[]; chunks: number[]; perChunk: [number, number][]; wide?: boolean };
const trak = (t: Track): Uint8Array =>
  box(
    'trak',
    box(
      'mdia',
      box('hdlr', be32(0), be32(0), t.handler, new Uint8Array(12)),
      box(
        'minf',
        box(
          'stbl',
          box('stsz', be32(0), be32(0), be32(t.sizes.length), ...t.sizes.map(be32)),
          box('stsc', be32(0), be32(t.perChunk.length), ...t.perChunk.map(([first, count]) => cat(be32(first), be32(count), be32(1)))),
          t.wide
            ? box('co64', be32(0), be32(t.chunks.length), ...t.chunks.map(be64))
            : box('stco', be32(0), be32(t.chunks.length), ...t.chunks.map(be32)),
        ),
      ),
    ),
  );
const moov = (...tracks: Track[]): Uint8Array => box('moov', box('mvhd', new Uint8Array(20)), ...tracks.map(trak));

/** 100 frames of 1000 bytes each from `at`, 10 to a chunk */
const video = (at: number, wide = false): Track => ({
  handler: 'vide',
  sizes: Array(100).fill(1000),
  chunks: Array.from({ length: 10 }, (_, i) => at + i * 10_000),
  perChunk: [[1, 10]],
  wide,
});
const audio = (at: number): Track => ({ handler: 'soun', sizes: [50], chunks: [at], perChunk: [[1, 1]] });

function recording(b: Uint8Array): { reads: [number, number][]; reader: Reader } {
  const reads: [number, number][] = [];
  return { reads, reader: { size: b.length, read: async (at, len) => (reads.push([at, len]), b.slice(at, at + len)) } };
}
async function all(reader: Reader): Promise<Uint8Array[]> {
  const out: Uint8Array[] = [];
  for await (const parts of videoParts(reader)) out.push(cat(...parts));
  return out;
}
async function first(reader: Reader): Promise<Uint8Array> {
  for await (const parts of videoParts(reader)) return cat(...parts);
  throw new Error('nothing');
}

describe('samplesEnd', () => {
  it('finds where the first frames of the video track end, whatever the track order and the chunking', () => {
    const index = moov(audio(5), video(2000));
    expect(samplesEnd(index, 6)).toBe(2000 + 6 * 1000);
    // Into the second chunk
    expect(samplesEnd(index, 12)).toBe(12_000 + 2 * 1000);
    // Runs of chunks with different numbers of samples: 2 in the first, 3 in the others
    const runs = moov({ handler: 'vide', sizes: [10, 20, 30, 40, 50], chunks: [100, 500], perChunk: [[1, 2], [2, 3]], wide: true });
    expect(samplesEnd(runs, 2)).toBe(130);
    expect(samplesEnd(runs, 4)).toBe(500 + 30 + 40);
    expect(samplesEnd(runs, 60)).toBe(500 + 120);
  });

  it('says so when there is no video, or when the index lists no samples', () => {
    expect(samplesEnd(moov(audio(5)), 6)).toBeNull();
    expect(samplesEnd(moov({ handler: 'vide', sizes: [], chunks: [], perChunk: [] }), 6)).toBe(0);
  });
});

describe('videoParts', () => {
  it('reads an MP4 with the index at the end only up to the first frames, and puts the index before them', async () => {
    const at = ftyp.length + 8;
    const index = moov(video(at));
    const file = cat(ftyp, mdat(200_000), index);
    const { reads, reader } = recording(file);
    const made = await first(reader);
    // The start, the header and the index at the end: the 6 frames are within the start
    expect(reads).toEqual([[0, 65_536], [ftyp.length + 200_008, 16], [ftyp.length + 200_008, index.length]]);
    // ftyp, the index, then the file up to the sixth frame, with every offset moved by the size of the index
    expect(made).toEqual(cat(ftyp, moov(video(at + index.length)), file.subarray(ftyp.length, at + 6000)));
  });

  it('reads further when the first attempt gives no picture', async () => {
    const at = ftyp.length + 8;
    const index = moov(video(at));
    const file = cat(ftyp, mdat(200_000), index);
    const { reader } = recording(file);
    const made = await all(reader);
    expect(made.map((m) => m.length)).toEqual([at + 6000 + index.length, at + 60_000 + index.length]);
  });

  it('takes the start as it is when the index is before the frames', async () => {
    const probe = moov(video(0));
    const at = ftyp.length + probe.length + 8;
    const file = cat(ftyp, moov(video(at)), mdat(200_000));
    const { reads, reader } = recording(file);
    expect(await first(reader)).toEqual(file.subarray(0, at + 6000));
    expect(reads).toEqual([[0, 65_536]]);
  });

  it('reads the start further, step by step, for a fragmented MP4 and for other containers', async () => {
    const fragmented = cat(ftyp, moov({ handler: 'vide', sizes: [], chunks: [], perChunk: [] }), mdat(3_000_000));
    const { reader } = recording(fragmented);
    const made = await all(reader);
    const moovEnd = fragmented.length - 3_000_008;
    expect(made.map((m) => m.length)).toEqual([moovEnd + 256 * 1024, moovEnd + 1024 * 1024, fragmented.length]);

    const webm = cat([0x1a, 0x45, 0xdf, 0xa3], new Uint8Array(500_000));
    const { reads, reader: other } = recording(webm);
    expect((await all(other)).map((m) => m.length)).toEqual([256 * 1024, webm.length]);
    // What is held is not read again
    expect(reads).toEqual([
      [0, 65_536],
      [65_536, 256 * 1024 - 65_536],
      [256 * 1024, webm.length - 256 * 1024],
    ]);
  });

  it('gives nothing for sound only, or an MP4 without an index', async () => {
    expect(await all(recording(cat(ftyp, moov(audio(100)), mdat(1000))).reader)).toEqual([]);
    expect(await all(recording(cat(ftyp, mdat(1000))).reader)).toEqual([]);
  });
});

describe('urlReader', () => {
  it('asks for the range, and stops at the budget before reading', async () => {
    const asked: string[] = [];
    const fetched = globalThis.fetch;
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      asked.push(new Headers(init?.headers).get('Range')!);
      return new Response(new Uint8Array(10), { status: 206 });
    }) as typeof fetch;
    try {
      const r = urlReader('http://server/v', 1000, 25);
      expect((await r.read(0, 10)).length).toBe(10);
      expect((await r.read(990, 100)).length).toBe(10);
      await expect(r.read(10, 10)).rejects.toBeInstanceOf(OverBudget);
      expect(asked).toEqual(['bytes=0-9', 'bytes=990-999']);
    } finally {
      globalThis.fetch = fetched;
    }
  });
});
