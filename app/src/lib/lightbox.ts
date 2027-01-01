// チャットの画像と動画の一覧（拡大表示で前後にたどる順）。拡大表示そのもの（部品・前後の移動の仕様）は @3pino/viewer-kit-web/viewers

import type { Message } from './protocol/Message';
import { fileUrl } from './config';
import { attachmentRefs, bodyAttachmentNames, isImage, isVideo, type AttachmentRef } from './fileLink';
import { videoLightboxItem } from './viewers';

// 拡大表示の型と前後の移動の仕様は @3pino/viewer-kit-web/viewers（types）。ここは disnans のチャットの一覧だけ
export type { LightboxItem, LightboxGallery } from '@3pino/viewer-kit-web/viewers/types';
export { adjacentItem } from '@3pino/viewer-kit-web/viewers/types';
import type { LightboxItem } from '@3pino/viewer-kit-web/viewers/types';

/**
 * チャットの画像と動画の一覧（表示の順）。メッセージの並び順（古い→新しい）、1 メッセージの中は本文での出現順、
 * そのあとに本文に無い添付の画像と動画。本文の分は bodyMedia が決める（画像でも動画でもなければ null）。
 * 削除された添付と、本文に入っている添付（本文の側で出る）は、ここでは数えない
 */
export function chatMediaItems(messages: readonly Message[], bodyMedia: (ref: AttachmentRef) => LightboxItem | null): LightboxItem[] {
  const out: LightboxItem[] = [];
  for (const m of messages) {
    for (const ref of attachmentRefs(m.body)) {
      const item = bodyMedia(ref);
      if (item) out.push(item);
    }
    const linked = bodyAttachmentNames(m.body);
    for (const a of m.attachments) {
      if (a.deleted || linked.has(a.file_name.toLowerCase())) continue;
      const src = fileUrl(a.id, a.size);
      if (isImage(a.file_name, a.mime)) out.push({ src, alt: a.file_name, downloadUrl: src });
      else if (isVideo(a.file_name, a.mime)) out.push(videoLightboxItem(a.file_name, src));
    }
  }
  return out;
}
