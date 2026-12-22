// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { captureDom, type DomMode, type DomQuery, type DomResult } from './devDom';

const body = (html: string) => {
  document.body.innerHTML = html;
};
const bytes = (text: string) => new TextEncoder().encode(text).length;
const query = (selector: string, extra: Partial<DomQuery> = {}): DomQuery => ({
  selector, mode: { kind: 'outer' }, all: false, maxBytes: 128 * 1024, limit: 20, ...extra,
});
function read(selector: string, extra: Partial<DomQuery> = {}): DomResult {
  const captured = captureDom(document, query(selector, extra));
  if (!captured.ok) throw new Error(captured.code);
  return captured.result;
}
const value = (selector: string, mode: DomMode = { kind: 'outer' }, extra: Partial<DomQuery> = {}) =>
  read(selector, { mode, ...extra }).matches[0]!.value;

beforeEach(() => {
  document.head.innerHTML = '<title>Disnans</title>';
  body('');
});

describe('captureDom', () => {
  it('returns outerHTML of the first match and counts all matches', () => {
    body('<p class="a">x &amp; &lt;y&gt;<br></p><p>b</p>');
    expect(read('p')).toEqual({
      total: 2, returned: 1, truncated: false, truncated_bytes: false, truncated_depth: false,
      matches: [{ present: true, value: '<p class="a">x &amp; &lt;y&gt;<br></p>' }],
    });
  });

  it('reads the whole document from the html selector', () => {
    body('<img alt="q&quot;q">');
    expect(value('html')).toBe('<html><head><title>Disnans</title></head><body><img alt="q&quot;q"></body></html>');
  });

  it('returns innerHTML, text and attributes', () => {
    body('<div data-x="1"><b>bo</b>ld</div>');
    expect(value('div', { kind: 'inner' })).toBe('<b>bo</b>ld');
    expect(value('div', { kind: 'text' })).toBe('bold');
    expect(value('div', { kind: 'attr', name: 'data-x' })).toBe('1');
    expect(read('div', { mode: { kind: 'attr', name: 'title' } }).matches).toEqual([{ present: false, value: null }]);
  });

  it('accepts selectors with =, spaces and quotes', () => {
    body('<div class="message"><a class="author" href="x=y">a</a></div>');
    expect(value('a[href="x=y"]', { kind: 'text' })).toBe('a');
    expect(value('.message .author', { kind: 'text' })).toBe('a');
  });

  it('reads computed CSS values, including custom properties', () => {
    body('<div style="display: none; --accent: red">x</div>');
    expect(value('div', { kind: 'css', prop: 'display' })).toBe('none');
    expect(value('div', { kind: 'css', prop: '--accent' })).toBe('red');
    expect(value('div', { kind: 'css', prop: '--missing' })).toBe('');
  });

  it('counts, including zero matches', () => {
    body('<i></i><i></i>');
    expect(read('i', { mode: { kind: 'count' } })).toMatchObject({ total: 2, returned: 0, matches: [] });
    expect(read('.none', { mode: { kind: 'count' } }).total).toBe(0);
  });

  it('reports no match and an invalid selector', () => {
    for (const kind of ['outer', 'inner', 'text'] as const) {
      expect(captureDom(document, query('.none[data-secret=dummy-secret]', { mode: { kind } }))).toEqual({ ok: false, code: 'no_match' });
    }
    expect(captureDom(document, query('.dummy-secret, ['))).toEqual({ ok: false, code: 'invalid_selector' });
  });

  it('returns up to the limit with all', () => {
    body('<i>1</i><i>2</i><i>3</i>');
    const limited = read('i', { all: true, limit: 2 });
    expect(limited).toMatchObject({ total: 3, returned: 2, truncated: true, truncated_bytes: false, truncated_depth: false });
    expect(limited.matches.map((m) => m.value)).toEqual(['<i>1</i>', '<i>2</i>']);
    expect(read('i', { all: true })).toMatchObject({ returned: 3, truncated: false });
  });

  it('applies the maximum depth', () => {
    body('<div id="r"><p><b>deep</b></p></div>');
    expect(value('#r', { kind: 'outer' }, { maxDepth: 0 })).toBe('<div id="r"><!-- ... --></div>');
    expect(value('#r', { kind: 'outer' }, { maxDepth: 1 })).toBe('<div id="r"><p><!-- ... --></p></div>');
    expect(value('#r', { kind: 'inner' }, { maxDepth: 1 })).toBe('<p><!-- ... --></p>');
    expect(read('#r', { maxDepth: 1 })).toMatchObject({ truncated: true, truncated_depth: true });
    expect(read('#r', { maxDepth: 3 }).truncated).toBe(false);
  });

  it('stays within the byte budget without splitting code points', () => {
    body(`<p>${'あ😀'.repeat(100)}</p><p>b</p>`);
    for (const kind of ['outer', 'inner', 'text'] as const) {
      for (const maxBytes of [1, 20, 41, 42, 43, 100]) {
        const result = read('p', { mode: { kind }, maxBytes, all: true });
        const total = result.matches.reduce((sum, m) => sum + bytes(m.value ?? ''), 0);
        expect(total).toBeLessThanOrEqual(maxBytes);
        expect(result.matches.map((m) => m.value).join('')).not.toContain('\uFFFD');
        expect(result).toMatchObject({ truncated: true, truncated_bytes: true });
      }
    }
    expect(value('p', { kind: 'outer' }, { maxBytes: 100 })).toMatch(/^<p>あ😀.*<!-- truncated -->$/);
  });

  it('redacts password and sensitive fields in every mode', () => {
    body(`
      <div id="form">
        <input type="PassWord" value="s1">
        <input autocomplete="one-time-code" value="s2">
        <input name="api_key" value="s3">
        <input data-kind="session-id" value="s4">
        <textarea id="private-key">s5</textarea>
        <input aria-label="auth token" value="s6">
        <input name="author" value="visible">
      </div>
    `);
    for (const kind of ['outer', 'inner', 'text'] as const) {
      const out = value('#form', { kind })!;
      for (const secret of ['s1', 's2', 's3', 's4', 's5', 's6']) expect(out).not.toContain(secret);
    }
    expect(value('#form')).toContain('<textarea id="private-key">[REDACTED]</textarea>');
    expect(value('#form')).toContain('value="visible"');
    expect(value('[type="password" i]', { kind: 'attr', name: 'value' })).toBe('[REDACTED]');
    expect(value('[type="password" i]', { kind: 'attr', name: 'VALUE' })).toBe('[REDACTED]');
    expect(value('#private-key', { kind: 'text' })).toBe('[REDACTED]');
  });

  it('redacts sensitive attributes, but not look-alikes', () => {
    body('<div data-access-key="k1" data-token="k2" data-auth="k3" data-author="ann"></div>');
    expect(value('div')).toBe('<div data-access-key="[REDACTED]" data-token="[REDACTED]" data-auth="[REDACTED]" data-author="ann"></div>');
    expect(value('div', { kind: 'attr', name: 'data-token' })).toBe('[REDACTED]');
  });

  it('redacts secrets in URLs and omits long data URIs', () => {
    const data = `data:image/png;base64,${'A'.repeat(200)}`;
    body(`
      <div>
        <a href="https://user:pa55@example.test/x?jwt=abc&page=2#access_token=def">https://u:pw9@example.test/?sig=zzz</a>
        <img src="${data}" srcset="/a.png?token=qqq 1x, /b.png 2x">
        <form action="/go?code=c0de"></form>
      </div>
    `);
    const html = value('div')!;
    expect(html).toContain('href="https://[REDACTED]@example.test/x?jwt=[REDACTED]&amp;page=2#access_token=[REDACTED]"');
    expect(html).toContain('src="data:image/png;[OMITTED]"');
    expect(html).toContain('srcset="/a.png?token=[REDACTED] 1x, /b.png 2x"');
    for (const out of [html, value('div', { kind: 'text' })!, value('a', { kind: 'attr', name: 'href' })!]) {
      for (const secret of ['pa55', 'pw9', 'abc', 'def', 'zzz', 'qqq', 'c0de', 'AAAA']) expect(out).not.toContain(secret);
    }
  });

  it('omits script bodies, and style bodies unless style itself is selected', () => {
    body('<div><script>const a = 1;</script><style>.x { color: red; }</style></div>');
    expect(value('div')).toBe('<div><script><!-- script omitted --></script><style><!-- style omitted --></style></div>');
    expect(value('div', { kind: 'text' })).toBe('');
    expect(value('style')).toBe('<style>.x { color: red; }</style>');
    expect(value('style', { kind: 'text' })).toBe('.x { color: red; }');
    expect(value('script')).toBe('<script><!-- script omitted --></script>');
  });

  it('redacts token URLs when a style element is selected directly', () => {
    body('<style>.x { background: url("https://example.test/?token=secret123"); }</style>');
    for (const kind of ['outer', 'inner', 'text'] as const) {
      const output = value('style', { kind });
      expect(output).toContain('?token=[REDACTED]');
      expect(output).not.toContain('secret123');
    }
  });

  it('redacts bearer tokens and JWTs in text and attributes', () => {
    const jwt = `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(12)}`;
    body(`<p title="${jwt}">Bearer abcdefghijklmnop1234 and ${jwt}</p>`);
    expect(value('p')).toBe('<p title="[REDACTED]">Bearer [REDACTED] and [REDACTED]</p>');
    expect(value('p', { kind: 'text' })).toBe('Bearer [REDACTED] and [REDACTED]');
    expect(value('p', { kind: 'attr', name: 'title' })).toBe('[REDACTED]');
  });

  it('never changes the DOM', () => {
    body('<input type="password" value="pw"><a href="/?token=t">x</a><script>1</script>');
    const before = document.documentElement.outerHTML;
    const changes: MutationRecord[] = [];
    const observer = new MutationObserver((records) => changes.push(...records));
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    read('body', { maxDepth: 1, maxBytes: 50 });
    read('body', { mode: { kind: 'text' } });
    changes.push(...observer.takeRecords());
    observer.disconnect();
    expect(changes).toEqual([]);
    expect(document.documentElement.outerHTML).toBe(before);
  });
});
