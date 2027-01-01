// 画面共有の設定。デバイスの設定 `screenShare` に保存する（Rust が正規化する。null は未設定）
import type { ScreenSettingsPort, ScreenSettingsValue } from './types';
import { DeviceSettings, deviceSettings } from '../../stores/deviceSettings.svelte';

export const SCREEN_SETTINGS_DEFAULT: Readonly<ScreenSettingsValue> = Object.freeze({ fps: 5, quality: 'p720' });

export type ScreenShareSource = {
  /** 保存された値。null は未設定（まだ選ばれていない） */
  readonly stored: ScreenSettingsValue | null;
  write(value: ScreenSettingsValue): void;
  subscribe(fn: () => void): () => void;
};

function screenValue(v: unknown): ScreenSettingsValue | null {
  if (!v || typeof v !== 'object') return null;
  const { fps, quality } = v as Record<string, unknown>;
  if ((fps !== 5 && fps !== 20) || (quality !== 'p480' && quality !== 'p720' && quality !== 'p1080')) return null;
  return { fps, quality };
}

export class ScreenShareSettings implements ScreenSettingsPort {
  constructor(private readonly src: ScreenShareSource) {}

  get value(): ScreenSettingsValue {
    return this.src.stored ?? SCREEN_SETTINGS_DEFAULT;
  }

  patch(patch: Partial<ScreenSettingsValue>): void {
    this.src.write({ ...this.value, ...patch });
  }

  subscribe(fn: () => void): () => void {
    return this.src.subscribe(fn);
  }
}

export function screenShareSourceOf(ds: DeviceSettings): ScreenShareSource {
  return {
    get stored() {
      return screenValue(ds.raw.screenShare);
    },
    write: (value) => ds.set('screenShare', value),
    subscribe: (fn) => ds.subscribe(fn),
  };
}

/** A source for tests (remembers the written values) */
export function simpleSettingsSource(init: { stored?: ScreenSettingsValue | null } = {}) {
  let stored: ScreenSettingsValue | null = init.stored ?? null;
  const listeners = new Set<() => void>();
  const writes: ScreenSettingsValue[] = [];
  const notify = () => {
    for (const fn of [...listeners]) fn();
  };
  return {
    get stored() {
      return stored;
    },
    writes,
    write(value: ScreenSettingsValue) {
      writes.push(value);
      stored = value;
      notify();
    },
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  } satisfies ScreenShareSource & { writes: ScreenSettingsValue[] };
}

export const screenShareSettings = new ScreenShareSettings(screenShareSourceOf(deviceSettings));
