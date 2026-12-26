// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createThumbs, makeThumb, RETRY_AFTER_MS, type VideoSource } from './videoThumb';
import type { SizeStore } from './videoSizes';
import type { StoredThumb, Thumb, ThumbStore, VideoSize } from './videoThumbStore';

const source = (key: string): VideoSource => ({ url: `http://server/${key}`, size: 1000, key });
const thumb: Thumb = { picture: new Blob(['p'], { type: 'image/webp' }), width: 1080, height: 1920 };
const signal = new AbortController().signal;

function memoryStore(rows = new Map<string, StoredThumb>()): ThumbStore & { rows: Map<string, StoredThumb> } {
  return { rows, get: async (k) => rows.get(k), put: async (k, v) => void rows.set(k, v) };
}

function memorySizes(): SizeStore {
  const rows = new Map<string, VideoSize>();
  return { get: (k) => rows.get(k), put: (k, { width, height }) => void rows.set(k, { width, height }) };
}

/** Lets the pending promises run */
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => vi.restoreAllMocks());

describe('videoThumbs', () => {
  it('makes a thumbnail once, keeps it on the device and holds it', async () => {
    const store = memoryStore();
    const sizes = memorySizes();
    const make = vi.fn(async () => thumb);
    const thumbs = createThumbs({ store, sizes, make });
    expect(thumbs.held('a')).toBeUndefined();
    expect(thumbs.size('a')).toBeUndefined();
    const [one, two] = await Promise.all([thumbs.get(source('a'), signal), thumbs.get(source('a'), signal)]);
    expect([one, two]).toEqual([thumb, thumb]);
    expect(make).toHaveBeenCalledTimes(1);
    expect(thumbs.held('a')).toBe(thumb);
    expect(store.rows.get('a')).toEqual(thumb);

    // After a restart, the size is known without waiting, and the picture comes from the device: nothing is read
    const later = createThumbs({ store, sizes, make });
    expect(later.size('a')).toEqual({ width: 1080, height: 1920 });
    expect(await later.get(source('a'), signal)).toBe(thumb);
    expect(make).toHaveBeenCalledTimes(1);
  });

  it('remembers a video that no picture can be made of, and tries it again after a week', async () => {
    const store = memoryStore();
    const make = vi.fn(async () => null);
    const sizes = memorySizes();
    expect(await createThumbs({ store, sizes, make }).get(source('a'), signal)).toBeNull();
    expect(await createThumbs({ store, sizes, make }).get(source('a'), signal)).toBeNull();
    expect(make).toHaveBeenCalledTimes(1);
    vi.spyOn(Date, 'now').mockReturnValue(new Date().getTime() + RETRY_AFTER_MS + 1);
    await createThumbs({ store, sizes, make }).get(source('a'), signal);
    expect(make).toHaveBeenCalledTimes(2);
  });

  it('does not remember a failed read, or a failure while the app is hidden', async () => {
    const store = memoryStore();
    const make = vi.fn(async (): Promise<Thumb | null> => {
      throw new TypeError('offline');
    });
    const thumbs = createThumbs({ store, sizes: memorySizes(), make });
    expect(await thumbs.get(source('a'), signal)).toBeNull();
    expect(thumbs.held('a')).toBeUndefined();

    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    make.mockResolvedValueOnce(null);
    await thumbs.get(source('b'), signal);
    expect(thumbs.held('b')).toBeUndefined();
    expect(store.rows.size).toBe(0);
  });

  it('makes two at a time, and drops one that is given up before its turn', async () => {
    const running = new Map<string, (made: Thumb) => void>();
    const make = vi.fn((s: VideoSource) => new Promise<Thumb>((resolve) => running.set(s.key, resolve)));
    const thumbs = createThumbs({ store: memoryStore(), sizes: memorySizes(), make });
    const gone = new AbortController();
    void thumbs.get(source('a'), signal);
    void thumbs.get(source('b'), signal);
    const c = thumbs.get(source('c'), gone.signal);
    const d = thumbs.get(source('d'), signal);
    await settle();
    expect([...running.keys()]).toEqual(['a', 'b']);
    gone.abort();
    await expect(c).rejects.toBeDefined();
    running.get('a')!(thumb);
    await settle();
    expect([...running.keys()]).toEqual(['a', 'b', 'd']);
    running.get('b')!(thumb);
    running.get('d')!(thumb);
    expect(await d).toBe(thumb);
  });
});

describe('makeThumb', () => {
  /** A WebM (no index is read), longer than the first step */
  const webm = new Uint8Array(600 * 1024);
  webm.set([0x1a, 0x45, 0xdf, 0xa3]);
  function serve(): string[] {
    const asked: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const range = new Headers(init?.headers).get('Range')!;
      asked.push(range);
      const [from, to] = range.slice('bytes='.length).split('-').map(Number);
      return new Response(webm.slice(from, to + 1), { status: 206 });
    });
    return asked;
  }
  const video = { url: 'http://server/v', size: webm.length, key: 'v' };

  it('stops at the first picture', async () => {
    const asked = serve();
    const draw = vi.fn(async () => thumb);
    expect(await makeThumb(video, 8 * 1024 * 1024, draw)).toBe(thumb);
    expect(draw).toHaveBeenCalledTimes(1);
    expect(asked).toEqual(['bytes=0-65535', 'bytes=65536-262143']);
  });

  it('reads more while there is no picture, and tries the last once again', async () => {
    serve();
    const sizes: number[] = [];
    const draw = vi.fn(async (b: Blob) => (sizes.push(b.size), undefined));
    expect(await makeThumb(video, 8 * 1024 * 1024, draw)).toBeNull();
    expect(sizes).toEqual([256 * 1024, webm.length, webm.length]);
  });

  it('reads no more than the budget', async () => {
    serve();
    const draw = vi.fn(async () => undefined);
    expect(await makeThumb(video, 300 * 1024, draw)).toBeNull();
    expect(draw).toHaveBeenCalledTimes(1);
  });
});
