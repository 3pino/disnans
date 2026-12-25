import { nativeOrientation, type OrientationMode } from '../orientation';
import { deviceSettings } from './deviceSettings.svelte';
import { setScreenOrientation } from '../systemBars';
import { ui } from './ui.svelte';
import { commandErrorForLog } from '../logSafe';

/**
 * Android の画面の向き。設定（デバイスごと）と、全画面のメディアを見ているかで、ネイティブの向きを決めて渡す。
 * 全画面の検知: 写真の全画面（ui.lightbox）、共有映像などのメディア表示、プラグインの没入モード。
 */
class Orientation {
  /** 画面の向きの設定（このデバイスだけ。deviceSettings の値） */
  get mode(): OrientationMode {
    return deviceSettings.orientation;
  }
  /** プラグインが没入モード（全画面の画面共有など）にしているか */
  immersive = $state(false);
  private started = false;
  private mediaViews = $state(0);

  /** 全画面のメディアを見ているか */
  readonly mediaFullscreen = $derived(this.immersive || this.mediaViews > 0 || ui.lightbox !== null);
  readonly lock = $derived(nativeOrientation(this.mode, this.mediaFullscreen));
  /** 次の起動の直後の向き（全画面のメディアを見ていないときの向き） */
  private readonly startup = $derived(nativeOrientation(this.mode, false));

  set(mode: OrientationMode): void {
    deviceSettings.set('orientation', mode);
    this.push();
  }

  setImmersive(on: boolean): void {
    this.immersive = on;
  }

  /** メディアの表示中だけ回転判定へ加える。重ねて開いた表示や、二度の解除でも他の表示を解除しない。 */
  holdMediaView(): () => void {
    this.mediaViews++;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.mediaViews--;
    };
  }

  /** ネイティブへ、いまの向きを渡す（Android 以外では何もしない）。保存は Kotlin 側が行い、次の起動で読み込みの前に使う */
  private push(): void {
    setScreenOrientation(this.lock, this.startup).catch((e) => console.warn('could not change the screen orientation', commandErrorForLog(e)));
  }

  /** 起動のあとに1回呼ぶ。読み込み後にも同じ値を渡し直し、以後は向きが変わるたびに渡す */
  start(): void {
    if (this.started) return;
    this.started = true;
    $effect.root(() => {
      $effect(() => {
        void this.lock;
        void this.startup;
        this.push();
      });
    });
  }
}

export const orientation = new Orientation();
