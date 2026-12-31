// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { SCREEN_SETTINGS_DEFAULT, ScreenShareSettings, screenShareSourceOf, simpleSettingsSource } from './settings.svelte';
import { DeviceSettings, type DeviceDeps } from '../../stores/deviceSettings.svelte';
import type { DeviceApi, DeviceView } from '../../transport/device';
import type { ScreenSettingsValue } from './types';

const SAVED: ScreenSettingsValue = { fps: 5, quality: 'p480' };

describe('ScreenShareSettings（値の決まり方）', () => {
  it('未設定なら、既定（5 fps・720p）。読むだけで保存しない', () => {
    const src = simpleSettingsSource();
    const s = new ScreenShareSettings(src);
    expect(s.value).toEqual({ fps: 5, quality: 'p720' });
    expect(src.writes).toEqual([]);
  });

  it('保存があれば、それを返す', () => {
    const s = new ScreenShareSettings(simpleSettingsSource({ stored: SAVED }));
    expect(s.value).toEqual(SAVED);
  });

  it('既定の値は、読み手が書き換えても次の読みに影響しない（共有の定数を汚さない）', () => {
    const s = new ScreenShareSettings(simpleSettingsSource());
    expect(Object.isFrozen(SCREEN_SETTINGS_DEFAULT)).toBe(true);
    expect(s.value).toEqual({ fps: 5, quality: 'p720' });
  });
});

describe('ScreenShareSettings（変更）', () => {
  it('一部だけ変えると、今の値に足して保存する', () => {
    const src = simpleSettingsSource({ stored: SAVED });
    const s = new ScreenShareSettings(src);
    s.patch({ fps: 20 });
    expect(src.writes.at(-1)).toEqual({ fps: 20, quality: 'p480' });
  });

  it('変わったことを購読者へ知らせる（解除したあとは届かない）', () => {
    const src = simpleSettingsSource({ stored: SAVED });
    const s = new ScreenShareSettings(src);
    const fn = vi.fn();
    const off = s.subscribe(fn);
    s.patch({ fps: 20 });
    expect(fn).toHaveBeenCalledTimes(1);
    off();
    s.patch({ fps: 5 });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

// ---- デバイスの設定（DeviceSettings）と一緒に動く ----

function memory(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return {
    get: (k: string) => m.get(k) ?? null,
    set: (k: string, v: string | null) => (v === null ? m.delete(k) : m.set(k, v)),
  };
}

/** サーバーの中身を持つ偽の API（deviceSettings.test.ts と同じ形） */
function fakeServer(prefs: Record<string, unknown> | null) {
  let server: Record<string, unknown> | null = prefs === null ? null : { ...prefs };
  const api = {
    id: vi.fn(async () => 'dev-1'),
    register: vi.fn(async () => {}),
    read: vi.fn(async (): Promise<DeviceView> => ({ prefs: server ?? {}, updatedAt: server ? 1 : null, saved: server !== null })),
    write: vi.fn(async (_id: string, body: Record<string, unknown>): Promise<DeviceView> => {
      server = { ...body };
      return { prefs: server, updatedAt: 2, saved: true };
    }),
    list: vi.fn(async () => []),
    remove: vi.fn(async () => {}),
  };
  return { api: api as unknown as DeviceApi & typeof api, peek: () => server };
}

function devices(api: DeviceApi) {
  const local = memory();
  const d: DeviceDeps = { api, get: local.get, set: local.set };
  return new DeviceSettings(d);
}

describe('画面共有の設定と、デバイスの設定', () => {
  it('a value saved by an earlier version with a color setting is read, the color ignored', async () => {
    const srv = fakeServer({ screenShare: { fps: 20, quality: 'p1080', color: 'gray' } });
    const ds = devices(srv.api);
    const s = new ScreenShareSettings(screenShareSourceOf(ds));
    await ds.start();
    expect(s.value).toEqual({ fps: 20, quality: 'p1080' });
    expect(srv.api.write).not.toHaveBeenCalled();
  });
});
