// The video chunks the Android native sender writes (ScreenVideoTest.kt reads the same file), read by the receiver
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VideoOrder, parseVideoChunk, type VideoFrameData } from './video';

type Golden = {
  frames: { f: number; q: number; codec: 'vp8'; key: boolean; matrix: 'bt709' | null; data: string; chunks: string[] }[];
};
const golden = JSON.parse(readFileSync(new URL('../../../../src-tauri/plugins/screen/android/src/test/resources/screen-relay/video-golden-v1.json', import.meta.url), 'utf8')) as Golden;

describe('Android video sender (golden v1)', () => {
  it('is accepted by the receiver and put back together', () => {
    const order = new VideoOrder();
    const out: VideoFrameData[] = [];
    for (const frame of golden.frames) {
      for (const json of frame.chunks) {
        const chunk = parseVideoChunk(JSON.parse(json));
        expect(chunk).not.toBeNull();
        out.push(...order.push(chunk!, 0));
      }
    }
    expect(out).toEqual(golden.frames.map((f) => ({ f: f.f, q: f.q, key: f.key, codec: f.codec, matrix: f.matrix ?? undefined, data: f.data })));
  });
});
