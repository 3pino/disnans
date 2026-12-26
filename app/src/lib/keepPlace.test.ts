// @vitest-environment jsdom
// jsdom has no layout: the places and heights are given here
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keepPlace, PLACE_KEPT_EVENT } from './keepPlace';

let scroller: HTMLElement;
let card: HTMLElement;
let height = 0;
let top = 0;
let kept: number[] = [];

beforeEach(() => {
  scroller = document.createElement('div');
  scroller.style.overflowY = 'auto';
  // A row that scrolls sideways only is not the box to move
  const row = document.createElement('div');
  row.style.overflowY = 'hidden';
  card = document.createElement('a');
  row.append(card);
  scroller.append(row);
  document.body.append(scroller);
  height = 5000;
  kept = [];
  Object.defineProperty(scroller, 'scrollHeight', { get: () => height });
  scroller.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
  card.getBoundingClientRect = () => ({ top }) as DOMRect;
  scroller.scrollTop = 2000;
  scroller.addEventListener(PLACE_KEPT_EVENT, (e) => kept.push((e as CustomEvent<number>).detail));
});
afterEach(() => scroller.remove());

describe('keepPlace', () => {
  it('scrolls by as much as an element above the view grew, or shrank', () => {
    top = 40;
    keepPlace(card, () => (height += 120));
    expect(scroller.scrollTop).toBe(2120);
    keepPlace(card, () => (height -= 50));
    expect(scroller.scrollTop).toBe(2070);
    expect(kept).toEqual([120, -50]);
  });

  it('leaves the place when the element starts in the view, or keeps its height', () => {
    top = 100;
    keepPlace(card, () => (height += 120));
    top = 40;
    keepPlace(card, () => {});
    expect(scroller.scrollTop).toBe(2000);
    expect(kept).toEqual([]);
  });

  it('only runs the change outside a scrolled box', () => {
    let ran = false;
    keepPlace(document.createElement('a'), () => (ran = true));
    expect(ran).toBe(true);
  });
});
