// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ui } from './ui.svelte';

let narrow = false;
let changed: (e: { matches: boolean }) => void;

beforeAll(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('max-width') && narrow,
    addEventListener: (_: string, listener: typeof changed) => {
      if (query.includes('max-width')) changed = listener;
    },
  }));
  ui.init();
});

function resize(to: boolean) {
  narrow = to;
  changed({ matches: to });
}

const state = () => ({
  isMobile: ui.isMobile,
  class: document.documentElement.classList.contains('is-mobile'),
  touch: document.documentElement.dataset.devMobile === 'true',
});

describe('is-mobile', () => {
  it('follows the width, without the touch look', () => {
    expect(state()).toEqual({ isMobile: false, class: false, touch: false });
    resize(true);
    expect(state()).toEqual({ isMobile: true, class: true, touch: false });
    resize(false);
    expect(state()).toEqual({ isMobile: false, class: false, touch: false });
  });

  it('stays mobile while forced, whatever the width, and follows the width again after', () => {
    ui.forceMobile(true);
    expect(state()).toEqual({ isMobile: true, class: true, touch: true });
    resize(true);
    resize(false);
    expect(state()).toEqual({ isMobile: true, class: true, touch: true });
    ui.forceMobile(false);
    expect(state()).toEqual({ isMobile: false, class: false, touch: false });
  });
});
