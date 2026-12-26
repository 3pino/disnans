/**
 * 映像の並びが画面の中に見えている間を、画面共有に伝える Svelte の action。
 * 隠れている（display: none・高さ 0・スクロールの外）映像は、見ているとみなさない。
 */
import type { ScreenShareView, ScreenVideo } from './view';

type Params = { screen: Pick<ScreenShareView, 'showVideo'>; remote: boolean; local: boolean };

export function shownVideo(el: Element, params: Params) {
  let video: ScreenVideo = { remote: params.remote, local: params.local, visible: true };
  const handle = params.screen.showVideo(video);
  const change = (next: Partial<ScreenVideo>) => handle.update((video = { ...video, ...next }));
  const observer = typeof IntersectionObserver === 'function'
    ? new IntersectionObserver((entries) => change({ visible: entries.at(-1)?.isIntersecting ?? true }))
    : null;
  observer?.observe(el);
  return {
    update(next: Params) {
      if (next.remote !== video.remote || next.local !== video.local) change({ remote: next.remote, local: next.local });
    },
    destroy() {
      observer?.disconnect();
      handle.remove();
    },
  };
}
