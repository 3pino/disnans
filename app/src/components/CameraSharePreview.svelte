<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import Video from '@lucide/svelte/icons/video';
  import SwitchCamera from '@lucide/svelte/icons/switch-camera';
  import Modal from '@3pino/ui-kit-web/Modal.svelte';
  import Button from '@3pino/ui-kit-web/Button.svelte';
  import Loader from '@3pino/ui-kit-web/Loader.svelte';
  import { cameraErrorText } from '../lib/camera';
  import { facingOf, pickVideo, stopTracks, switchableCamera } from '../lib/call/screen/webCapture';
  import type { ScreenShareView } from '../lib/call/screen/view';
  import { errorForLog } from '../lib/logSafe';

  // カメラの共有を始める前のプレビュー。映像を見て、向きを選んでから「共有を開始」で始める（開いた映像をそのまま共有に渡す）。
  // 向きは前回の向き（無ければ外カメラ）。切り替えは、カメラが 2 つ以上あるときだけ出す。閉じたら、渡していない映像は止める
  let { screen, onclose }: { screen: ScreenShareView; onclose: () => void } = $props();

  let video: HTMLVideoElement | undefined = $state();
  let facing = $state(untrack(() => screen.cameraFacing));
  let canSwitch = $state(false);
  let ready = $state(false);
  let error = $state<string | null>(null);
  /** 起動の番号。古い起動の結果は捨てる（切り替えを連打しても、最後の 1 回だけ生かす） */
  let generation = 0;
  let stream: MediaStream | null = null;

  function stopStream(): void {
    stopTracks(stream);
    stream = null;
    ready = false;
  }

  async function open(): Promise<void> {
    const my = ++generation;
    stopStream();
    error = null;
    try {
      const s = await pickVideo('camera', screen.settings.value.fps, facing);
      if (my !== generation) {
        stopTracks(s);
        return;
      }
      stream = s;
      facing = facingOf(s, facing);
      if (video) {
        video.srcObject = s;
        try {
          await video.play();
        } catch {
          /* 自動再生できなくても、映像は autoplay で出る */
        }
      }
      ready = true;
      const ok = await switchableCamera();
      if (my === generation) canSwitch = ok;
    } catch (e) {
      if (my !== generation) return;
      console.error('[camera-share] could not start the camera', errorForLog(e));
      error = cameraErrorText(e);
    }
  }

  function switchCamera(): void {
    facing = facing === 'environment' ? 'user' : 'environment';
    screen.rememberFacing(facing);
    void open();
  }

  function start(): void {
    const s = stream;
    if (!s || !ready) return;
    // 映像は共有へ渡す（ここでは止めない）
    stream = null;
    generation++;
    void screen.startCamera(s);
    onclose();
  }

  onMount(() => {
    untrack(() => void open());
    return () => {
      generation++;
      stopStream();
    };
  });
</script>

<Modal title="カメラを共有" {onclose} width={480}>
  <div class="camera-share-preview">
    <div class="camera-share-preview-frame">
      <video bind:this={video} class="camera-share-preview-video" class:camera-share-preview-mirror={facing === 'user'} playsinline muted autoplay aria-label="共有するカメラの映像"></video>
      {#if !ready && !error}<Loader center label="カメラを起動中" class="camera-share-preview-wait" />{/if}
    </div>
    {#if error}<p class="camera-share-preview-error" role="alert">{error}</p>{/if}
    <div class="modal-actions camera-share-preview-actions">
      {#if canSwitch}
        <Button class="camera-share-preview-switch" icon={SwitchCamera} onclick={switchCamera}>カメラを切り替え</Button>
      {/if}
      <Button class="camera-share-preview-cancel" onclick={onclose}>キャンセル</Button>
      <Button class="camera-share-preview-start" variant="primary" icon={Video} disabled={!ready} onclick={start}>共有を開始</Button>
    </div>
  </div>
</Modal>

<style>
  .camera-share-preview {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }
  .camera-share-preview-frame {
    position: relative;
    display: flex;
  }
  .camera-share-preview-frame :global(.camera-share-preview-wait) {
    position: absolute;
    inset: 0;
  }
  .camera-share-preview-video {
    width: 100%;
    max-height: 60vh;
    border-radius: var(--radius);
    background: var(--surface-2);
    object-fit: contain;
  }
  /* 内カメラは鏡のように見せる（相手に送る映像は反転しない） */
  .camera-share-preview-mirror {
    transform: scaleX(-1);
  }
  .camera-share-preview-error {
    margin: 0;
    color: var(--danger);
    font-size: var(--fs-md);
  }
  .camera-share-preview-actions {
    flex-wrap: wrap;
  }
</style>
