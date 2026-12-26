// Keeps what is being read in its place when something above it changes its height. The message list does not leave
// this to the browser (overflow-anchor: none; WebKit has no scroll anchoring either).

/** Sent to the scrolled box after it was scrolled here; detail: by how many pixels */
export const PLACE_KEPT_EVENT = 'disnans:place-kept';

/** The box that `el` is scrolled in vertically */
export function scrollerOf(el: Element): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const { overflowY } = getComputedStyle(p);
    if (overflowY === 'auto' || overflowY === 'scroll') return p;
  }
  return null;
}

/**
 * Runs `change`, which changes the size of `el` and has updated the page when it returns. When `el` starts above the top
 * of the view of its scrolled box, the box is scrolled by as much as its contents grew, so that what follows `el` stays
 * where it was. An `el` that starts in the view grows downward, as usual.
 */
export function keepPlace(el: Element, change: () => void): void {
  const scroller = scrollerOf(el);
  if (!scroller || el.getBoundingClientRect().top >= scroller.getBoundingClientRect().top) return change();
  const before = scroller.scrollHeight;
  change();
  const grown = scroller.scrollHeight - before;
  if (!grown) return;
  scroller.scrollTop += grown;
  scroller.dispatchEvent(new CustomEvent(PLACE_KEPT_EVENT, { detail: grown }));
}
