// 共有（Android の共有メニュー）で受け取ったファイルと文章を、take() されるまで置いておく

class ShareInbox {
  files = $state<File[]>([]);
  text = $state<string>('');

  push(files: File[], text = ''): void {
    if (files.length > 0) this.files = [...this.files, ...files];
    if (text) this.text = this.text ? `${this.text}\n${text}` : text;
  }

  take(): { files: File[]; text: string } {
    const got = { files: [...this.files], text: this.text };
    this.files = [];
    this.text = '';
    return got;
  }
}

export const shareInbox = new ShareInbox();
