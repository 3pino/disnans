import { describe, expect, it } from 'vitest';
import { nativeOrientation, type OrientationMode } from './orientation';

describe('nativeOrientation', () => {
  it('デバイスの設定に従うは、全画面かどうかによらず user', () => {
    expect(nativeOrientation('auto', false)).toBe('user');
    expect(nativeOrientation('auto', true)).toBe('user');
  });

  it('自動回転は、全画面かどうかによらずセンサーで回す', () => {
    expect(nativeOrientation('sensor', false)).toBe('sensor');
    expect(nativeOrientation('sensor', true)).toBe('sensor');
  });

  it('向きを固定は、全画面でも縦に固定', () => {
    expect(nativeOrientation('portrait', false)).toBe('portrait');
    expect(nativeOrientation('portrait', true)).toBe('portrait');
  });

  it('メディアのみ自動回転は、全画面のメディアを見ている間だけセンサーで回す', () => {
    expect(nativeOrientation('media', false)).toBe('portrait');
    expect(nativeOrientation('media', true)).toBe('sensor');
  });

  it('知らない値は、デバイスの設定に従う', () => {
    expect(nativeOrientation('sideways' as OrientationMode, false)).toBe('user');
  });
});
