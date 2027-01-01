import { isAndroid } from './platform';
import { deviceSettings } from './stores/deviceSettings.svelte';

// このデバイスの種類（アイコン用）

export const DEVICE_KINDS = ['smartphone', 'tablet', 'laptop', 'monitor'] as const;
export type DeviceKind = (typeof DEVICE_KINDS)[number];

export const DEVICE_KIND_LABELS: Record<DeviceKind, string> = {
  smartphone: 'スマートフォン',
  tablet: 'タブレット',
  laptop: 'ノートPC',
  monitor: 'デスクトップ',
};

export function guessDeviceKind(userAgent?: string): DeviceKind {
  const android = userAgent === undefined ? isAndroid() : /android/i.test(userAgent);
  return android ? 'smartphone' : 'laptop';
}

class DeviceKindStore {
  /** リアクティブ。未設定なら推測 */
  get value(): DeviceKind {
    return (deviceSettings.deviceKind as DeviceKind | null) ?? guessDeviceKind();
  }

  /** null で推測に戻す */
  set(kind: DeviceKind | null): void {
    deviceSettings.set('deviceKind', kind);
  }
}

export const deviceKind = new DeviceKindStore();
