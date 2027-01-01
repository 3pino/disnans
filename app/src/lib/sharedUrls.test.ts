// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { applyServerUrl, fileUrl, sharedFileUrl } from './config';
import { serverPdfThumbUrl } from './sharedUrls';

afterEach(() => {
  localStorage.clear();
  applyServerUrl(null);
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
