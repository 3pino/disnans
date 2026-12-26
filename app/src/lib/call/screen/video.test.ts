import { describe, expect, it } from 'vitest';
import { VideoOrder, VIDEO_GAP_MS, VIDEO_PARTIAL_MS, VIDEO_TAIL_MS, parseVideoChunk, readCodecs, splitVideo, type VideoChunk } from './video';

const frame = (q: number, key = false, data = 'QUJD', chunkChars?: number): VideoChunk[] =>
  splitVideo({ f: 1000 + q, q, key, codec: 'vp9' }, data, chunkChars);

function feed(order: VideoOrder, chunks: VideoChunk[], now = 0): number[] {
  return chunks.flatMap((c) => order.push(c, now)).map((f) => f.q);
}

describe('screen.video chunks', () => {
  it('splits a frame and puts it back together in any chunk order', () => {
    const chunks = frame(0, true, 'abcdefgh', 3);
    expect(chunks.map((c) => [c.i, c.n, c.d, c.k])).toEqual([[0, 3, 'abc', 1], [1, 3, 'def', 1], [2, 3, 'gh', 1]]);
    const order = new VideoOrder();
    expect(order.push(chunks[2]!, 0)).toEqual([]);
    expect(order.push(chunks[0]!, 0)).toEqual([]);
    expect(order.push(chunks[1]!, 0)).toEqual([{ f: 1000, q: 0, key: true, codec: 'vp9', data: 'abcdefgh' }]);
  });

  it('accepts only well-formed chunks', () => {
    const good = frame(3)[0]!;
    expect(parseVideoChunk(good)).toEqual(good);
    for (const bad of [null, {}, { ...good, k: 2 }, { ...good, c: 'av1' }, { ...good, q: 1.5 }, { ...good, i: 1 }, { ...good, n: 65, i: 0 }, { ...good, d: '' }, { ...good, d: 5 }]) {
      expect(parseVideoChunk(bad)).toBeNull();
    }
  });

  it('carries the color matrix on key frames only, and drops an unknown one', () => {
    const head = { f: 1, q: 0, codec: 'vp9', matrix: 'smpte170m' } as const;
    expect(splitVideo({ ...head, key: true }, 'QUJD')[0]!.m).toBe('smpte170m');
    expect(splitVideo({ ...head, key: false }, 'QUJD')[0]).not.toHaveProperty('m');
    const good = splitVideo({ ...head, key: true }, 'QUJD')[0]!;
    expect(parseVideoChunk(good)).toEqual(good);
    expect(parseVideoChunk({ ...good, m: 'rgb' })).not.toHaveProperty('m');
    expect(new VideoOrder().push(good, 0)[0]!.matrix).toBe('smpte170m');
  });

  it('reads the announced codecs and ignores unknown ones', () => {
    expect(readCodecs(['av1', 'vp8', 'vp9'])).toEqual(['vp9', 'vp8']);
    expect(readCodecs(undefined)).toEqual([]);
    expect(readCodecs('vp9')).toEqual([]);
  });
});

describe('frame order', () => {
  it('starts at a key frame and gives out frames with no holes', () => {
    const order = new VideoOrder();
    expect(feed(order, frame(4))).toEqual([]);
    expect(order.needKey).toBe(true);
    expect(feed(order, frame(5, true))).toEqual([5]);
    expect(order.needKey).toBe(false);
    expect(feed(order, frame(6))).toEqual([6]);
    expect(feed(order, frame(6))).toEqual([]);
    expect(feed(order, frame(3))).toEqual([]);
  });

  it('keeps delta frames that overtake their key frame', () => {
    const order = new VideoOrder();
    expect(feed(order, frame(1))).toEqual([]);
    expect(feed(order, frame(0, true))).toEqual([0, 1]);
  });

  it('holds frames after a hole, then asks for a key frame', () => {
    const order = new VideoOrder();
    feed(order, frame(0, true));
    expect(feed(order, frame(2), 100)).toEqual([]);
    expect(order.check(100 + VIDEO_GAP_MS - 1)).toBe(1);
    expect(order.needKey).toBe(false);
    order.check(100 + VIDEO_GAP_MS);
    expect(order.needKey).toBe(true);
    expect(feed(order, frame(3), 500)).toEqual([]);
    expect(feed(order, frame(4, true), 600)).toEqual([4]);
    expect(order.check(600)).toBeNull();
  });

  it('a late frame that fills the hole in time is used', () => {
    const order = new VideoOrder();
    feed(order, frame(0, true));
    expect(feed(order, frame(2), 0)).toEqual([]);
    expect(feed(order, frame(1), 50)).toEqual([1, 2]);
    order.check(10_000);
    expect(order.needKey).toBe(false);
  });

  it('a lost newest frame is found from the number told by the sender', () => {
    const order = new VideoOrder();
    feed(order, frame(0, true));
    order.noteSent(0, 0);
    expect(order.check(5000)).toBeNull();
    order.noteSent(1, 100);
    order.check(100 + VIDEO_TAIL_MS - 1);
    expect(order.needKey).toBe(false);
    order.check(100 + VIDEO_TAIL_MS);
    expect(order.needKey).toBe(true);
  });

  it('a frame still arriving is waited for, however long all of it takes', () => {
    const order = new VideoOrder();
    feed(order, frame(0, true));
    const big = frame(1, false, 'x'.repeat(10), 2);
    order.noteSent(1, 0);
    for (let i = 0; i < 4; i++) {
      order.push(big[i]!, i * 1000);
      order.check(i * 1000 + 999);
      expect(order.needKey).toBe(false);
    }
    expect(feed(order, [big[4]!], 4000)).toEqual([1]);
  });

  it('a frame whose chunks stop arriving while later messages come is lost', () => {
    const order = new VideoOrder();
    feed(order, frame(0, true));
    order.push(frame(1, false, 'abcd', 2)[0]!, 0);
    order.passed();
    order.check(VIDEO_PARTIAL_MS);
    expect(order.needKey).toBe(true);
  });

  it('waits for the rest of a frame while nothing at all arrives (a stalled link)', () => {
    const order = new VideoOrder();
    const chunks = frame(0, true, 'abcd', 2);
    order.push(chunks[0]!, 0);
    order.check(60_000);
    expect(feed(order, [chunks[1]!], 60_000)).toEqual([0]);
    expect(order.lostKeys).toBe(0);
  });

  it('counts the key frames that arrived only in part, until one is whole', () => {
    const order = new VideoOrder();
    for (let n = 0; n < 3; n++) {
      // The second chunk is dropped on the way, the next frame arrives
      order.push(frame(2 * n, true, 'abcd', 2)[0]!, n * 2000);
      feed(order, frame(2 * n + 1), n * 2000 + 100);
      order.check(n * 2000 + VIDEO_PARTIAL_MS);
      expect(order.lostKeys).toBe(n + 1);
    }
    feed(order, frame(10, true), 10_000);
    expect(order.lostKeys).toBe(0);
  });

  it('knows that a key frame is on its way', () => {
    const order = new VideoOrder();
    order.push(frame(0, true, 'abcd', 2)[0]!, 100);
    expect(order.receivingKey(200)).toBe(true);
    expect(order.receivingKey(100 + VIDEO_PARTIAL_MS)).toBe(false);
  });

  it('a new key frame is used even when the sender restarted its numbering', () => {
    const order = new VideoOrder();
    feed(order, frame(50, true));
    feed(order, frame(51));
    order.noteSent(51, 0);
    const restarted = splitVideo({ f: 9000, q: 0, key: true, codec: 'vp9' }, 'QUJD');
    expect(feed(order, restarted)).toEqual([0]);
    expect(feed(order, splitVideo({ f: 9001, q: 1, key: false, codec: 'vp9' }, 'QUJD'))).toEqual([1]);
    order.check(10_000);
    expect(order.needKey).toBe(false);
  });

  it('after reset, waits for a key frame and ignores older frames', () => {
    const order = new VideoOrder();
    feed(order, frame(5, true));
    order.reset();
    expect(order.needKey).toBe(true);
    expect(feed(order, frame(4, true))).toEqual([]);
    expect(feed(order, frame(6, true))).toEqual([6]);
  });
});
