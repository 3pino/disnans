// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pickVideo } from './webCapture';

function camera(facingMode: string | undefined) {
  const track = { stop: vi.fn(), getSettings: () => (facingMode ? { facingMode } : {}) };
  return { track, stream: { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream };
}
function stubMedia(getUserMedia: ReturnType<typeof vi.fn>) {
  vi.stubGlobal('navigator', { userAgent: 'fake', mediaDevices: { getUserMedia } });
}

describe('pickVideo (camera)', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for the wanted side with ideal, and keeps the stream when it opened that side', async () => {
    const back = camera('environment');
    const getUserMedia = vi.fn().mockResolvedValueOnce(back.stream);
    stubMedia(getUserMedia);
    expect(await pickVideo('camera', 5, 'environment')).toBe(back.stream);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(getUserMedia.mock.calls[0][0].video.facingMode).toEqual({ ideal: 'environment' });
  });

  it('when the phone ignores ideal and opens the front camera, closes it and asks for the back one with exact', async () => {
    const front = camera('user');
    const back = camera('environment');
    const getUserMedia = vi.fn().mockResolvedValueOnce(front.stream).mockResolvedValueOnce(back.stream);
    stubMedia(getUserMedia);
    expect(await pickVideo('camera', 5, 'environment')).toBe(back.stream);
    expect(front.track.stop).toHaveBeenCalled();
    expect(getUserMedia.mock.calls[1][0].video.facingMode).toEqual({ exact: 'environment' });
  });

  it('with no camera on the wanted side, opens whichever there is', async () => {
    const front = camera('user');
    const again = camera('user');
    const err = Object.assign(new Error('none'), { name: 'OverconstrainedError' });
    const getUserMedia = vi.fn().mockResolvedValueOnce(front.stream).mockRejectedValueOnce(err).mockResolvedValueOnce(again.stream);
    stubMedia(getUserMedia);
    expect(await pickVideo('camera', 5, 'environment')).toBe(again.stream);
    expect(getUserMedia.mock.calls[2][0].video.facingMode).toBeUndefined();
  });

  it('a camera that does not report its side (a PC webcam) is kept as it is', async () => {
    const webcam = camera(undefined);
    const getUserMedia = vi.fn().mockResolvedValueOnce(webcam.stream);
    stubMedia(getUserMedia);
    expect(await pickVideo('camera', 5, 'environment')).toBe(webcam.stream);
    expect(getUserMedia).toHaveBeenCalledTimes(1);
  });
});
