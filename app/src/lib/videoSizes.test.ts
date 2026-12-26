// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { createSizes, SIZES_MAX } from './videoSizes';

beforeEach(() => localStorage.clear());

describe('videoSizes', () => {
  it('keeps a size for the next start', () => {
    createSizes().put('a', { width: 1080, height: 1920 });
    expect(createSizes().get('a')).toEqual({ width: 1080, height: 1920 });
    expect(createSizes().get('b')).toBeUndefined();
  });

  it('removes the oldest above the limit, and starts over from a broken value', () => {
    const sizes = createSizes();
    for (let i = 0; i <= SIZES_MAX; i++) sizes.put(`k${i}`, { width: 2, height: 1 });
    expect(createSizes().get('k0')).toBeUndefined();
    expect(createSizes().get(`k${SIZES_MAX}`)).toEqual({ width: 2, height: 1 });
    localStorage.setItem('disnans.videoSizes', '{');
    expect(createSizes().get('k1')).toBeUndefined();
  });
});
