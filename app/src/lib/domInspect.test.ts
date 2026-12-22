// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { captureDomSnapshot, type DomInspectQuery } from './domInspect';

const capture = (query: Partial<DomInspectQuery> = {}) =>
  captureDomSnapshot(document, { maxBytes: 128 * 1024, limit: 20, ...query });
const body = (html: string) => {
  document.body.innerHTML = html;
};
const bytes = (text: string) => new TextEncoder().encode(text).length;

beforeEach(() => {
  document.head.innerHTML = '<title>Disnans</title>';
  body('');
});

describe('captureDomSnapshot', () => {
  it('serializes the whole document with its doctype', () => {
    document.insertBefore(document.doctype ?? document.implementation.createDocumentType('html', '', ''), document.documentElement);
    body('<p class="a">x &amp; &lt;y&gt;</p><br><img alt="q&quot;q">');
    const reply = capture();
    expect(reply).toMatchObject({ ok: true, title: 'Disnans', totalMatches: 1, returnedMatches: 1, truncated: false, truncationReasons: [] });
    expect(reply.html).toBe(
      '<!DOCTYPE html>\n<html><head><title>Disnans</title></head><body><p class="a">x &amp; &lt;y&gt;</p><br><img alt="q&quot;q"></body></html>',
    );
  });

  it('returns the matches of a selector joined by newlines', () => {
    body('<p>a</p><div><p>b</p></div>');
    expect(capture({ selector: 'p' })).toMatchObject({ totalMatches: 2, returnedMatches: 2, html: '<p>a</p>\n<p>b</p>' });
  });

  it('succeeds with no matches', () => {
    expect(capture({ selector: '.none' })).toMatchObject({ ok: true, totalMatches: 0, returnedMatches: 0, html: '' });
  });

  it('reports an invalid selector', () => {
    expect(capture({ selector: '[' })).toMatchObject({ ok: false, code: 'invalid_selector' });
  });

  it('applies the limit', () => {
    body('<i>1</i><i>2</i><i>3</i>');
    expect(capture({ selector: 'i', limit: 2 })).toMatchObject({
      totalMatches: 3, returnedMatches: 2, truncated: true, truncationReasons: ['limit'], html: '<i>1</i>\n<i>2</i>',
    });
  });

  it('applies the maximum depth', () => {
    body('<div id="r"><p><b>deep</b></p></div>');
    expect(capture({ selector: '#r', maxDepth: 0 })).toMatchObject({ html: '<div id="r"><!-- ... --></div>', truncationReasons: ['max_depth'] });
    expect(capture({ selector: '#r', maxDepth: 1 }).html).toBe('<div id="r"><p><!-- ... --></p></div>');
    expect(capture({ selector: '#r', maxDepth: 3 })).toMatchObject({ truncated: false });
  });

  it('stays within the byte budget without splitting code points', () => {
    body(`<p>${'あ😀'.repeat(100)}</p>`);
    for (const maxBytes of [1, 20, 40, 41, 42, 43, 100]) {
      const reply = capture({ selector: 'p', maxBytes });
      expect(bytes(reply.html!)).toBeLessThanOrEqual(maxBytes);
      expect(reply.html).not.toContain('\uFFFD');
      expect(reply.truncationReasons).toContain('max_bytes');
    }
    expect(capture({ selector: 'p', maxBytes: 100 }).html).toMatch(/^<p>あ😀.*<!-- truncated -->$/);
  });

  it('redacts password and sensitive fields', () => {
    body(`
      <input type="PassWord" value="s1">
      <input autocomplete="one-time-code" value="s2">
      <input autocomplete="cc-number" value="s3">
      <input name="api_key" value="s4">
      <input data-kind="session-id" value="s5">
      <textarea id="private-key">s6</textarea>
      <input aria-label="auth token" value="s7">
      <input name="author" value="visible">
    `);
    const html = capture().html!;
    for (const secret of ['s1', 's2', 's3', 's4', 's5', 's6', 's7']) expect(html).not.toContain(secret);
    expect(html).toContain('<textarea id="private-key">[REDACTED]</textarea>');
    expect(html).toContain('value="visible"');
  });

  it('redacts sensitive attributes on any element', () => {
    body('<div data-access-key="k1" data-token="k2" data-name="ok"></div>');
    expect(capture({ selector: 'div' }).html).toBe('<div data-access-key="[REDACTED]" data-token="[REDACTED]" data-name="ok"></div>');
  });

  it('redacts secrets in URLs and omits long data URIs', () => {
    const data = `data:image/png;base64,${'A'.repeat(200)}`;
    body(`
      <a href="https://user:pa55@example.test/x?token=abc&page=2#access_token=def">l</a>
      <img src="${data}" srcset="/a.png?sig=zzz 1x, /b.png 2x">
      <form action="/go?code=c0de"></form>
    `);
    const html = capture().html!;
    expect(html).toContain('href="https://[REDACTED]@example.test/x?token=[REDACTED]&amp;page=2#access_token=[REDACTED]"');
    expect(html).toContain(`src="data:image/png;[omitted ${data.length} chars]"`);
    expect(html).toContain('srcset="/a.png?sig=[REDACTED] 1x, /b.png 2x"');
    expect(html).toContain('action="/go?code=[REDACTED]"');
    for (const secret of ['pa55', 'abc', 'def', 'zzz', 'c0de', 'AAAA']) expect(html).not.toContain(secret);
  });

  it('omits script bodies, and style bodies unless style itself is selected', () => {
    body('<div><script>const a = 1;</script><style>.x { color: red; }</style></div>');
    expect(capture({ selector: 'div' }).html).toBe(
      '<div><script><!-- [omitted] --></script><style><!-- [omitted 18 bytes] --></style></div>',
    );
    expect(capture({ selector: 'style' }).html).toBe('<style>.x { color: red; }</style>');
    expect(capture({ selector: 'script' }).html).toBe('<script><!-- [omitted] --></script>');
  });

  it('redacts bearer tokens and JWTs in text', () => {
    const jwt = `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`;
    body(`<p>Bearer abcdefghijklmnop1234 and ${jwt}</p>`);
    expect(capture({ selector: 'p' }).html).toBe('<p>Bearer [REDACTED] and [REDACTED]</p>');
  });

  it('never changes the DOM', () => {
    body('<input type="password" value="pw"><a href="/?token=t">x</a><script>1</script>');
    const before = document.documentElement.outerHTML;
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    capture({ maxDepth: 1, maxBytes: 50 });
    capture();
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes).toEqual([]);
    expect(document.documentElement.outerHTML).toBe(before);
  });
});
