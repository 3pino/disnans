/** 「ファイルを追加」パネル（カメラ・画像・ファイル・最新の画像）の開閉 */
class AttachPanel {
  open = $state(false);

  show(): void {
    this.open = true;
  }

  hide(): void {
    this.open = false;
  }

  toggle(): void {
    this.open = !this.open;
  }
}

export const attachPanel = new AttachPanel();
