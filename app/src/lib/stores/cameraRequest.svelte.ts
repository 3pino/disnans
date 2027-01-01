/** 「写真を撮る」の依頼。依頼は1回ずつで、取り出されるまで残る */
class CameraRequest {
  pending = $state(false);

  request(): void {
    this.pending = true;
  }

  take(): boolean {
    const was = this.pending;
    this.pending = false;
    return was;
  }
}

export const cameraRequest = new CameraRequest();
