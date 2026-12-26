// The sizes of the videos whose thumbnail has been made on this device, so that the box of one has its shape from the
// first render (the pictures are in IndexedDB, which cannot be read at once).
import { getItem, setItem } from '@3pino/app-kit-web/core/storage';
import type { VideoSize } from './videoThumbStore';

const KEY = 'disnans.videoSizes';
/** Entries kept; the oldest are removed first */
export const SIZES_MAX = 1000;

export type SizeStore = {
  get(key: string): VideoSize | undefined;
  put(key: string, size: VideoSize): void;
};

export function createSizes(): SizeStore {
  let kept: Map<string, [number, number]> | undefined;
  const all = (): Map<string, [number, number]> => {
    if (kept) return kept;
    try {
      kept = new Map(JSON.parse(getItem(KEY) ?? '[]'));
    } catch {
      kept = new Map();
    }
    return kept;
  };
  return {
    get(key) {
      const size = all().get(key);
      return size && { width: size[0], height: size[1] };
    },
    put(key, { width, height }) {
      const map = all();
      const old = map.get(key);
      if (old?.[0] === width && old[1] === height) return;
      map.delete(key);
      map.set(key, [width, height]);
      if (map.size > SIZES_MAX) map.delete(map.keys().next().value!);
      setItem(KEY, JSON.stringify([...map]));
    },
  };
}
