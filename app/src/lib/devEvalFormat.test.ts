// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { formatEvalValue } from './devEvalFormat.js';

const format = (value: unknown, max = 512 * 1024) => formatEvalValue(value, max);
const json = (value: unknown) => ({ json_serializable: true, value, truncated: false });
const other = (display: string) => ({ json_serializable: false, value: null, display, truncated: false });

describe('formatEvalValue', () => {
  it.each([
    [null, 'null'],
    [true, 'boolean'],
    [1.5, 'number'],
    ['text', 'string'],
    [[1, ['a']], 'array'],
    [{ a: { b: [null] } }, 'object'],
  ])('keeps JSON values: %j', (value, type) => {
    expect(format(value)).toMatchObject({ type, ...json(value) });
  });

  it('displays a string as it is and other JSON values as JSON', () => {
    expect(format('a"b').display).toBe('a"b');
    expect(format({ a: 1 }).display).toBe('{"a":1}');
  });

  it.each([
    [undefined, 'undefined', 'undefined'],
    [Number.NaN, 'number', 'NaN'],
    [Number.POSITIVE_INFINITY, 'number', 'Infinity'],
    [Number.NEGATIVE_INFINITY, 'number', '-Infinity'],
    [123n, 'bigint', '123n'],
    [Symbol('s'), 'symbol', 'Symbol(s)'],
    [function foo() {}, 'function', '[Function: foo]'],
    [new TypeError('bad'), 'error', 'TypeError: bad'],
    [new Date(0), 'date', '1970-01-01T00:00:00.000Z'],
    [/a+/g, 'regexp', '/a+/g'],
    [new Map([['k', 1]]), 'map', 'Map(1) { "k" => 1 }'],
    [new Set([1, 2]), 'set', 'Set(2) { 1, 2 }'],
    [{ a: undefined }, 'object', '{ a: undefined }'],
  ])('describes what JSON cannot hold: %s', (value, type, display) => {
    expect(format(value)).toMatchObject({ type, ...other(display) });
  });

  it('describes elements', () => {
    const div = document.createElement('div');
    div.id = 'app';
    div.className = 'shell';
    expect(format(div)).toMatchObject(other('<div#app.shell>'));
  });

  it('marks circular references, and allows shared ones', () => {
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(format(loop)).toMatchObject(other('{ a: 1, self: [Circular] }'));
    const shared = { n: 1 };
    expect(format([shared, shared])).toMatchObject(json([{ n: 1 }, { n: 1 }]));
  });

  it('keeps a __proto__ key as data', () => {
    const parsed = JSON.parse('{"__proto__": 1}') as unknown;
    expect(JSON.stringify(format(parsed).value)).toBe('{"__proto__":1}');
  });

  it('caps the output size', () => {
    for (const value of ['x'.repeat(10_000), Array.from({ length: 10_000 }, () => 'abc'), window]) {
      const result = format(value, 1000);
      expect(result.truncated).toBe(true);
      expect(result.value).toBeNull();
      expect(result.display.length).toBeLessThan(3000);
    }
  });
});
