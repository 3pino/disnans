// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { applyServerUrl, fileUrl, sharedFileUrl } from './config';
import { pdfSource, readUrl, serverPdfThumbUrl } from './sharedUrls';
import { fileLinkView } from './fileLink';
import type { SharedEntry } from './protocol/SharedEntry';

afterEach(() => {
  localStorage.clear();
  applyServerUrl(null);
});

describe('中身の版を入れた URL', () => {
  const attachment = (over: Partial<SharedEntry> & { version?: string } = {}): SharedEntry & { version?: string } => ({
    name: 'a.pdf', path: 'attachments/a.pdf', kind: 'file', size: 3, modified: 7, mime: 'application/pdf', message_id: 'm', file_id: 'F', ...over,
  });
  const shared = { path: 'docs/b.mp4', name: 'b.mp4', mime: 'video/mp4', file_id: null, message_id: null };

  it('版があれば版、無ければ（版を返さないサーバー）大きさと更新時刻', () => {
    expect(readUrl(attachment({ version: 'x-1' }))).toContain('/api/files/F?v=x-1');
    expect(readUrl(attachment({ version: 'x-1' }), true)).toContain('/api/files/F/thumb?v=x-1');
    expect(readUrl(attachment())).toContain('/api/files/F?v=3');
    expect(readUrl(attachment({ ...shared, version: 'y-2' }))).toContain('/api/shared/docs/b.mp4?v=y-2');
    expect(readUrl(attachment(shared))).toContain('/api/shared/docs/b.mp4?v=7-3');
  });

  it('大きさと更新時刻が同じ上書きでも、サムネイルを作り直す', () => {
    expect(pdfSource(attachment({ version: 'x' }))?.key).not.toBe(pdfSource(attachment({ version: 'y' }))?.key);
    const video = (version: string) => {
      const entry = attachment({ name: 'v.mp4', path: 'attachments/v.mp4', mime: 'video/mp4', version });
      const view = fileLinkView({ path: entry.path, alias: null, embed: true }, { kind: 'found', entry }, new Set());
      return view.kind === 'embedVideo' ? [view.thumbKey, view.src] : [];
    };
    expect(video('x')).toEqual(['file:F:x', fileUrl('F', 'x')]);
  });
});

describe('サーバーが作る PDF のサムネイルの URL', () => {
  it('添付は /thumb、共有フォルダのファイルは ?thumb=1', () => {
    applyServerUrl('http://100.83.29.24:8100/disnans');
    expect(serverPdfThumbUrl(fileUrl('abc', 3))).toBe('http://100.83.29.24:8100/disnans/api/files/abc/thumb?v=3');
    expect(serverPdfThumbUrl(sharedFileUrl('卒1/問題.pdf', { size: 3, modified: 7 }))).toBe(
      'http://100.83.29.24:8100/disnans/api/shared/%E5%8D%921/%E5%95%8F%E9%A1%8C.pdf?v=7-3&thumb=1',
    );
  });

  it('すでに付いている問い合わせ（dev_user など）は残す', () => {
    applyServerUrl('http://100.83.29.24:8100/disnans');
    expect(serverPdfThumbUrl('http://100.83.29.24:8100/disnans/api/shared/a.pdf?dev_user=alice')).toBe(
      'http://100.83.29.24:8100/disnans/api/shared/a.pdf?dev_user=alice&thumb=1',
    );
  });

  it('サーバーが無い・別のサーバー・ファイルの URL でないものは null（自分で描く）', () => {
    applyServerUrl('http://100.83.29.24:8100/disnans');
    expect(serverPdfThumbUrl('http://example.com/disnans/api/files/abc')).toBeNull();
    expect(serverPdfThumbUrl('http://100.83.29.24:8100/disnans/api/messages')).toBeNull();
    // すでにサムネイルの URL・フォルダ・IDの無い URL は、もう一度変えない
    expect(serverPdfThumbUrl('http://100.83.29.24:8100/disnans/api/files/abc/thumb')).toBeNull();
    expect(serverPdfThumbUrl('http://100.83.29.24:8100/disnans/api/files/')).toBeNull();
    expect(serverPdfThumbUrl('http://100.83.29.24:8100/disnans/api/shared/')).toBeNull();
    expect(serverPdfThumbUrl('blob:http://localhost/1')).toBeNull();
  });

  it('サーバーを指定しない（同じ場所から配る）ときも、相対のまま使える', () => {
    applyServerUrl(null);
    const out = serverPdfThumbUrl(fileUrl('abc', 3));
    expect(out).toBe(`${location.origin}/api/files/abc/thumb?v=3`);
  });
});
