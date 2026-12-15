import { describe, expect, it } from 'vitest';
import { textLightboxItem, viewerKind } from './viewers';

describe('拡大表示の種類', () => {
  it('画像・PDF・文字を見分ける。他は null', () => {
    expect(viewerKind('a.png', 'image/png')).toBe('image');
    expect(viewerKind('a.pdf', 'application/pdf')).toBe('pdf');
    expect(viewerKind('main.rs', 'application/octet-stream')).toBe('text');
    expect(viewerKind('notes.md', 'text/markdown')).toBe('text');
    expect(viewerKind('data.zip', 'application/zip')).toBeNull();
    expect(viewerKind('data.bin', 'application/octet-stream')).toBeNull();
  });

  it('知らない拡張子は、中身を読まないと分からないので、開かない（ダウンロードのまま）', () => {
    expect(viewerKind('thing.xyz', 'application/octet-stream')).toBeNull();
  });
});

describe('文字のファイルの拡大表示', () => {
  it('文字なら 1 件（種類 text・保存の URL は同じ）。名前が言語の見分けに使われる', () => {
    expect(textLightboxItem('script.ahk', '/api/files/1')).toEqual({ src: '/api/files/1', alt: 'script.ahk', downloadUrl: '/api/files/1', kind: 'text' });
  });

  it('文字でなければ null（画像・PDF・他のファイルは、ここでは開かない）', () => {
    expect(textLightboxItem('a.png', '/f', 'image/png')).toBeNull();
    expect(textLightboxItem('a.pdf', '/f', 'application/pdf')).toBeNull();
    expect(textLightboxItem('a.zip', '/f', 'application/zip')).toBeNull();
  });
});
