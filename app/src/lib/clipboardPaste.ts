import { pasteSource } from '@3pino/app-kit-web/core/pasteSource';
import { invokeNative } from '@3pino/app-kit-web/core/nativeInvoke';

// OS のクリップボードの文字と「何があるか」を読む。画像は clipboardImage.ts の readClipboardImage。
// Android の clipboard_peek は説明だけ見るので「貼り付けました」の通知は出ない。

/** unknown は確認できない */
export type ClipboardPeek = { text: boolean; image: boolean } | 'unknown';

export async function peekClipboard(): Promise<ClipboardPeek> {
  try {
    if (pasteSource().android) {
      return await invokeNative<{ text: boolean; image: boolean }>('notifier', 'clipboard_peek');
    }
    const { readImage, readText } = await import('@tauri-apps/plugin-clipboard-manager');
    const text = await readText().then((t) => t !== '', () => false);
    let image = false;
    try {
      await (await readImage()).close();
      image = true;
    } catch {
      // 画像が無い
    }
    return { text, image };
  } catch {
    return 'unknown';
  }
}

/** 無い・読めないときは null */
export async function readClipboardText(): Promise<string | null> {
  try {
    if (pasteSource().android) {
      const res = await invokeNative<{ text: string } | null>('notifier', 'clipboard_text');
      return res?.text || null;
    }
    const { readText } = await import('@tauri-apps/plugin-clipboard-manager');
    return (await readText()) || null;
  } catch {
    return null;
  }
}

export function clipboardTextName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `clipboard-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.txt`;
}
