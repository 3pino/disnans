import type { ScreenSource } from './types';

export function stopTracks(stream: MediaStream | null): void {
  for (const track of stream?.getTracks() ?? []) { try { track.stop(); } catch { /* すでに終了 */ } }
}
export function isCaptureCancelled(error: unknown): boolean {
  return error instanceof Error && ['AbortError', 'NotAllowedError', 'PermissionDeniedError'].includes(error.name);
}
export function captureFailure(source: ScreenSource, error: unknown): string {
  const name = error instanceof Error ? error.name : '';
  if (source === 'camera') {
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'カメラの使用が許可されていません。アプリの権限設定で許可してください';
    if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'カメラが見つかりません';
    if (name === 'NotReadableError') return 'カメラを開けません（ほかのアプリが使っているかもしれません）';
  }
  return source === 'camera' ? 'カメラを取得できませんでした' : '画面を取得できませんでした';
}

export type CameraFacing = 'user' | 'environment';

/**
 * 制約を受け付けない場合だけ制約なしで試す。画面の拒否を勝手に別ソースへ替えない。
 * カメラは facing の向きを望む（既定は外カメラ。向きの無い PC のカメラでは、制約は無視される）。
 */
export async function pickVideo(source: ScreenSource, fps: number, facing: CameraFacing = 'environment'): Promise<MediaStream> {
  const media = navigator.mediaDevices;
  const pick = (video: MediaTrackConstraints | boolean) => source === 'camera'
    ? media.getUserMedia({ video, audio: false })
    : media.getDisplayMedia({ video, audio: false });
  const frameRate = { ideal: fps, max: 30 };
  let stream: MediaStream;
  try { stream = await pick(source === 'camera' ? { frameRate, facingMode: { ideal: facing } } : { frameRate }); }
  catch (error) {
    if (!(error instanceof Error) || !['OverconstrainedError', 'TypeError', 'NotSupportedError'].includes(error.name)) throw error;
    return pick(true);
  }
  if (source !== 'camera') return stream;
  // Some Android WebViews ignore an `ideal` facingMode and open the front camera. When the track reports the other side, ask for it with `exact`
  const got = stream.getVideoTracks()[0]?.getSettings?.().facingMode;
  if ((got === 'user' || got === 'environment') && got !== facing) {
    // Phones open one camera at a time, so close the first before asking for the other side
    stopTracks(stream);
    try { return await media.getUserMedia({ video: { frameRate, facingMode: { exact: facing } }, audio: false }); }
    catch { return pick({ frameRate }); /* No camera on that side: open whichever there is */ }
  }
  return stream;
}

export async function switchableCamera(): Promise<boolean> {
  try {
    const media = navigator.mediaDevices;
    if (!media?.getSupportedConstraints?.().facingMode) return false;
    if (!media.enumerateDevices) return true;
    return (await media.enumerateDevices()).filter((d) => d.kind === 'videoinput').length >= 2;
  } catch { return false; }
}

/** 映像の向き（分からなければ fallback） */
export function facingOf(stream: MediaStream | null, fallback: CameraFacing): CameraFacing {
  const f = stream?.getVideoTracks()[0]?.getSettings?.().facingMode;
  return f === 'user' || f === 'environment' ? f : fallback;
}

/** 反対の向きのカメラ。current は、映像から向きが分からないときの今の向き */
export async function oppositeCamera(stream: MediaStream, fps: number, current: CameraFacing = 'environment'): Promise<MediaStream> {
  const now = facingOf(stream, current);
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { facingMode: { exact: now === 'environment' ? 'user' : 'environment' }, frameRate: { ideal: fps, max: 30 } },
  });
}
