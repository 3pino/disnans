<script lang="ts">
  import { onDestroy, setContext, untrack } from 'svelte';
  import Maximize from '@lucide/svelte/icons/maximize';
  import Minimize from '@lucide/svelte/icons/minimize';
  import PictureInPicture from '@lucide/svelte/icons/picture-in-picture';
  import SwitchCamera from '@lucide/svelte/icons/switch-camera';
  import IconButton from '@3pino/ui-kit-web/IconButton.svelte';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import LightboxView from '@3pino/viewer-kit-web/viewers/LightboxView.svelte';
  import { defaultViewers } from '@3pino/viewer-kit-web/viewers';
  import { ui } from '../lib/stores/ui.svelte';
  import { commandHost } from '../lib/commandHost.svelte';
  import { isAndroid } from '../lib/platform';
  import { setImmersive } from '../lib/systemBars';
  import { orientation } from '../lib/stores/orientation.svelte';
  import type { LightboxItem } from '@3pino/viewer-kit-web/viewers/types';
  import { startWebPip, webPipAvailable, type WebPip } from '../lib/call/screen/webPip';
  import type { ScreenShareView } from '../lib/call/screen/view';
  import type { ScreenPipPort } from '../lib/call/screen/types';
  import { orderViews, viewLabel } from '../lib/call/screen/order';
  import { videoStream } from '../lib/call/screen/videoStream';
  import { commandErrorForLog } from '../lib/logSafe';
  import LiveVideoViewer, { LIVE_VIDEO, type LiveVideoContext } from './LiveVideoViewer.svelte';

  // 共有の全画面の表示（重ねて開く）。写真の拡大表示（Lightbox）と同じ部品（LightboxView）に、ライブの映像を載せる。
  // 拡大・移動（ピンチ・ダブルタップ・ホイール・ドラッグ）と、上のバー・デバイスの安全域（ノッチ）は、写真の拡大表示と同じもの。
  // 戻る（Android）と Esc で閉じる。小窓（Android は本体の PiP、デスクトップは canvas の映像）と全画面（Android は没入、他は Fullscreen API）。
  // 共有者が止めた・いなくなったら閉じる。映像が無いあいだは「映像を待っています」

  let { screen, nameOf, pip = null, myUserId = null }: { screen: ScreenShareView; nameOf: (userId: string) => string; pip?: ScreenPipPort | null; myUserId?: string | null } = $props();

  // 見られる映像（自分のこのデバイス > 自分の別のデバイス > 他の人）。選ばれているもの（無ければ先頭の相手）を出す
  const views = $derived(orderViews(screen, myUserId));
  const current = $derived(views.find((v) => v.peer === screen.selectedPeer) ?? views.find((v) => !v.local) ?? null);
  const open = $derived(screen.viewerOpen && current !== null);
  const heading = $derived(current ? viewLabel(current, nameOf) : '');
  /** 自分のカメラ（動画の要素に直接入れる。静止画の拡大表示には載らない） */
  const localCamera = $derived(current?.local === true && screen.localStream !== null);
  /** Android は、全画面ボタンではなく映像のタップで没入（バーを隠す）。それ以外は、従来の全画面ボタンとタップで閉じる */
  const android = isAndroid();

  let root = $state<HTMLElement | null>(null);
  /** LightboxView の最上位の要素（全画面・フォーカス用） */
  let fullscreen = $state(false);
  let webPipOn = $state(false);
  let pipNative = $state(false);
  let immersive = false;
  let web: WebPip | null = null;
  /** 開いた回の番号。閉じたあとに終わった非同期（小窓・全画面）を、後始末して捨てるための印 */
  let session = 0;
  /** 開く前にフォーカスがあった場所（閉じたら戻す） */
  let returnFocus: HTMLElement | null = null;

  /** 共有の映像を、拡大表示の 1 件として渡す（フレームが変わっても同じ key なので、拡大・移動は保つ） */
  const item = $derived<LightboxItem | null>(
    localCamera ? null
    : current?.video ? { src: `live:${current.peer}`, alt: heading, downloadUrl: '', kind: 'live', key: `screen:${current.peer}` }
    : current?.dataUrl ? { src: current.dataUrl, alt: heading, downloadUrl: current.dataUrl, key: `screen:${current.peer}` }
    : null,
  );
  const viewers = { ...defaultViewers, live: LiveVideoViewer };
  setContext<LiveVideoContext>(LIVE_VIDEO, () => current?.video ?? null);
  /** いま表示している画像の要素（小窓の映像の元） */
  const shownPicture = (): HTMLImageElement | HTMLCanvasElement | null =>
    current?.video?.canvas ?? root?.querySelector<HTMLImageElement>('.lightbox-slide-current .image-viewer-image') ?? null;
  const pictureSizeOf = (p: HTMLImageElement | HTMLCanvasElement): [number, number] =>
    p instanceof HTMLImageElement ? [p.naturalWidth, p.naturalHeight] : [p.width, p.height];

  // 見る映像が無くなったら閉じる（他にあれば、他へ）
  $effect(() => {
    if (screen.viewerOpen && current === null) screen.closeViewer();
  });

  // 開いている間は、表示している映像を伝える（相手は見ている間だけ映像を送る）。デスクトップの小窓は、アプリが裏でも見える
  const showingRemote = $derived(open && current !== null && !current.local);
  const showingLocal = $derived(open && current !== null && current.local);
  $effect(() => {
    const video = { remote: showingRemote, local: showingLocal, pip: webPipOn };
    if (!video.remote && !video.local) return;
    return untrack(() => {
      const handle = screen.showVideo(video);
      return () => handle.remove();
    });
  });

  // 開いたら表示にフォーカスを移し、閉じたら元の場所へ戻す。外から閉じられたときは、全画面・小窓も片付ける
  $effect(() => {
    if (open) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      untrack(() => root?.focus());
      return;
    }
    untrack(() => {
      session++;
      void leaveFullscreen();
      stopWeb();
      const back = returnFocus;
      returnFocus = null;
      if (back?.isConnected) back.focus();
    });
  });

  // 写真と同じく、拡大して見ている間は「メディア」の自動回転に含める。閉じる・共有終了・破棄で解除する。
  $effect(() => {
    if (!open) return;
    return untrack(() => orientation.holdMediaView());
  });

  // 開いているあいだだけ、戻る（Android）と Esc に応える
  $effect(() => {
    if (!open) return;
    // 登録と外すのは、この effect の依存にしない（ui の一覧を読んで書くと、effect が自分で回り続けてしまう）
    const off = untrack(() => ui.addPluginBack(() => close()));
    const onKey = (e: KeyboardEvent) => {
      // 上の層や入力欄の操作を奪わない。
      if (e.defaultPrevented || ui.lightbox || ui.confirmReq || commandHost.paletteOpen) return;
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      untrack(off);
      window.removeEventListener('keydown', onKey);
    };
  });

  // 小窓の状態（Android の本体の PiP）。外から閉じられたら反映する
  $effect(() => {
    if (!pip) return;
    pipNative = pip.active;
    return pip.onChange(() => (pipNative = pip.active));
  });

  // デスクトップの全画面（Fullscreen API）の状態
  $effect(() => {
    const onChange = () => (fullscreen = document.fullscreenElement !== null && document.fullscreenElement === root);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  });

  // 新しい画像が来たら、小窓の映像も描き替える（読み込めてから描く）
  $effect(() => {
    const url = current?.dataUrl;
    if (!url || !web) return;
    const probe = new Image();
    probe.onload = () => web?.draw(probe);
    probe.src = url;
  });
  $effect(() => {
    const video = current?.video;
    if (!video || !webPipOn) return;
    return untrack(() => video.subscribe((picture) => web?.draw(picture)));
  });

  function close(): void {
    screen.closeViewer();
  }

  onDestroy(() => {
    session++;
    void leaveFullscreen();
    stopWeb();
  });

  function stopWeb(): void {
    const w = web;
    web = null;
    webPipOn = false;
    w?.close();
  }

  // ---- 全画面・小窓 ----

  async function toggleFullscreen(): Promise<void> {
    if (isAndroid()) {
      const want = !immersive;
      const mine = session;
      immersive = want;
      try {
        await setImmersive(want);
      } catch (e) {
        if (mine === session) immersive = !want;
        console.error('could not enter immersive mode', commandErrorForLog(e));
        if (mine === session) ui.toast('全画面にできませんでした', 'error');
        return;
      }
      // 終わる前に閉じていたら、閉じた側の後始末（解除）に任せる
      if (mine !== session) {
        if (want) await setImmersive(false).catch(() => {});
        return;
      }
      fullscreen = want;
      return;
    }
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await root?.requestFullscreen();
    } catch (e) {
      console.error('could not enter full screen', commandErrorForLog(e));
      ui.toast('全画面にできませんでした', 'error');
    }
  }

  async function leaveFullscreen(): Promise<void> {
    if (immersive) {
      immersive = false;
      fullscreen = false;
      await setImmersive(false).catch(() => {});
    } else if (document.fullscreenElement && document.fullscreenElement === root) {
      await document.exitFullscreen().catch(() => {});
    }
  }

  async function togglePip(): Promise<void> {
    if (pip?.supported) {
      const shown = shownPicture();
      const [width, height] = shown ? pictureSizeOf(shown) : [0, 0];
      const aspect = width > 0 && height > 0 ? { width, height } : undefined;
      const ok = await pip.enter(aspect ? { aspect } : undefined).catch(() => false);
      if (!ok) ui.toast('小窓にできませんでした', 'error');
      return;
    }
    if (web) {
      stopWeb();
      return;
    }
    const first = shownPicture();
    if (!first || !webPipAvailable()) {
      ui.toast('この環境では小窓を表示できません', 'error');
      return;
    }
    const mine = session;
    try {
      const made = await startWebPip(first, () => {
        if (web === made) stopWeb();
      });
      // 始まる前に閉じていた・他で止めた場合は、今できた小窓を直ちに片付ける
      if (mine !== session || !open) {
        made.close();
        return;
      }
      web = made;
      webPipOn = true;
    } catch (e) {
      console.error('could not open picture-in-picture', commandErrorForLog(e));
      if (mine === session) {
        stopWeb();
        ui.toast('小窓にできませんでした', 'error');
      }
    }
  }

  const pipAvailable = $derived((pip?.supported ?? false) || webPipAvailable());

  /** 自分のカメラを押したとき。映像の上なら、Android は没入の切り替え、他は閉じる。映像の外は閉じる */
  function onCameraTap(e: MouseEvent): void {
    if (android && (e.target as HTMLElement).tagName === 'VIDEO') void toggleFullscreen();
    else close();
  }
</script>

{#if open && current}
  <LightboxView
    {item}
    open
    layer={60}
    navigable={false}
    closeOnEscape={false}
    chrome={!pipNative && !(android && fullscreen)}
    download={false}
    viewers={viewers}
    class="screen-viewer"
    tabIndex={-1}
    tapMode={android ? 'media' : 'close'}
    onmediatap={() => void toggleFullscreen()}
    onclose={close}
    bind:element={root}
  >
    {#snippet title()}
      <!-- 見る画面の切り替えは、通話画面の映像の列からする。ここには置かない -->
      <span class="screen-viewer-title">{heading}</span>
    {/snippet}
    {#snippet actions()}
      {#if pipAvailable}
        <IconButton label="小窓で見る" title="小窓で見る" icon={PictureInPicture} active={webPipOn} onclick={() => void togglePip()} disabled={!(current.dataUrl || current.video) || localCamera} />
      {/if}
      {#if current.local && screen.source === 'camera' && screen.canSwitchCamera}
        <IconButton label="カメラを切り替え" title="前と後ろのカメラを切り替える" icon={SwitchCamera} disabled={screen.switching} onclick={() => void screen.switchCamera()} />
      {/if}
      <!-- Android は、映像を押して没入する（バーも隠す）ので、全画面のボタンは出さない -->
      {#if !android}
        <IconButton
          label={fullscreen ? '全画面を解く' : '全画面'}
          title={fullscreen ? '全画面を解く' : '全画面'}
          icon={fullscreen ? Minimize : Maximize}
          onclick={() => void toggleFullscreen()}
        />
      {/if}
    {/snippet}
    {#snippet empty()}
      {#if localCamera && screen.localStream}
        <!-- 自分のカメラ（動画）。映像を押すと、Android は没入、他は閉じる。映像の外を押すと閉じる -->
        <div class="screen-viewer-camera" role="presentation" onclick={onCameraTap}>
          <video class="screen-viewer-camera-video" use:videoStream={screen.localStream} muted playsinline aria-label="自分のカメラ"></video>
        </div>
      {:else}
        <div class="screen-viewer-wait"><Loader center label="映像の受信待ち" /></div>
      {/if}
    {/snippet}
  </LightboxView>
{/if}

<style>
  .screen-viewer-title {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .screen-viewer-camera {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
  }
  .screen-viewer-camera-video {
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 96px);
    object-fit: contain;
  }
  .screen-viewer-wait {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    margin: 0;
    text-align: center;
    pointer-events: none;
  }
</style>
