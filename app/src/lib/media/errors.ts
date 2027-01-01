/** OS の画像取得・小窓の失敗 */
export class MediaError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'MediaError';
  }
}
