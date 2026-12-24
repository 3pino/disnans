// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readDragShadowStyle, rgbStringToHex } from './dragShadowStyle';

describe('dragShadowStyle', () => {
  it('converts rgb and rgba strings into Android hex colors', () => {
    expect(rgbStringToHex('rgb(19, 25, 31)')).toBe('#13191F');
    expect(rgbStringToHex('rgba(20, 88, 143, 0.5)')).toBe('#8014588F');
    expect(rgbStringToHex('rgb(228 236 245 / 1)')).toBe('#E4ECF5');
    expect(rgbStringToHex('oklch(0.5 0.1 248)')).toBeNull();
  });

  it('reads CSS custom properties from :root', () => {
    const root = document.documentElement;
    root.style.setProperty('--surface', '#E4ECF5');
    root.style.setProperty('--surface-2', '#D7DFE8');
    root.style.setProperty('--border', '#C3CCD4');
    root.style.setProperty('--text', '#151B21');
    root.style.setProperty('--accent', '#14588F');
    root.style.setProperty('--ghost-w', '240px');
    root.style.setProperty('--ghost-h', '46px');
    root.style.setProperty('--ghost-y', '0px');
    root.style.setProperty('--radius-lg', '14px');
    root.style.setProperty('--space-6', '12px');
    root.style.setProperty('--space-5', '10px');
    root.style.setProperty('--fs-base', '14px');
    root.style.setProperty('--grab-ms', '260ms');
    const style = readDragShadowStyle();
    expect(style).toMatchObject({
      bg: '#E4ECF5',
      surface2: '#D7DFE8',
      border: '#C3CCD4',
      text: '#151B21',
      accent: '#14588F',
      widthDp: 240,
      heightDp: 46,
      offsetYDp: 0,
      radiusDp: 14,
      padXDp: 12,
      gapDp: 10,
      textSizeDp: 14,
      grabMs: 260,
    });
  });
});
