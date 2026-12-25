import { describe, expect, it } from 'vitest';
import { commandErrorForLog, errorForLog, urlForLog } from './logSafe';
import { HttpError } from './transport/httpError';

describe('errorForLog', () => {
  it('keeps the message of engine errors only', () => {
    expect(errorForLog(new TypeError('x is not a function'))).toBe('TypeError: x is not a function');
    expect(errorForLog(new Error('report.pdf is missing'))).toBe('Error');
    expect(errorForLog(new DOMException('Permission denied', 'NotAllowedError'))).toBe('NotAllowedError: Permission denied');
    expect(errorForLog(new DOMException("'#secret' is not a valid selector", 'SyntaxError'))).toBe('SyntaxError');
  });

  it('removes what a kept message quotes', () => {
    // ProseMirror quotes the start of a node's content, cut in the middle of the text
    const invalid = new RangeError('Invalid content for node paragraph: <"secret dr');
    expect(errorForLog(invalid)).toBe('RangeError: Invalid content for node paragraph: <"…"');
    expect(errorForLog(new TypeError("Cannot create property 'a' on string 'secret draft'"))).toBe(
      "TypeError: Cannot create property 'a' on string '…'",
    );
    expect(errorForLog(new TypeError("Cannot use 'in' operator to search for 'length' in secret draft"))).toBe(
      "TypeError: Cannot use 'in' operator to search for 'length' in …",
    );
    // WebKit quotes the text `new URL` could not parse
    expect(errorForLog(new TypeError('"secret draft" cannot be parsed as a URL.'))).toBe('TypeError: "…" cannot be parsed as a URL.');
  });

  it('writes the kind of server, command and thrown errors, without their text', () => {
    expect(errorForLog(new HttpError(404, 'link_missing', 'attachments/secret.pdf'))).toBe('Error status=404 code=link_missing');
    expect(errorForLog({ code: 'stale', message: 'secret' })).toBe('object code=stale');
    expect(errorForLog({ name: 'secret text', code: 'secret text' })).toBe('object');
    expect(errorForLog('invalid args: secret')).toBe('string');
  });
});

describe('commandErrorForLog', () => {
  it('keeps the reason of a command error without quoted values', () => {
    expect(commandErrorForLog('invalid type: string "a \\"secret\\" draft", expected u32 in `secret_field`')).toBe(
      'invalid type: string "…", expected u32 in `…`',
    );
    expect(commandErrorForLog('settings.jsonc cannot be read: expected value at line 1 column 1')).toBe(
      'settings.jsonc cannot be read: expected value at line 1 column 1',
    );
    expect(commandErrorForLog(new Error('secret'))).toBe('Error');
  });
});

describe('urlForLog', () => {
  it('drops user, password, query and fragment', () => {
    expect(urlForLog('http://user:password@host:8100/disnans?token=abc#x')).toBe('http://host:8100/disnans');
    expect(urlForLog('not a url')).toBe('(url)');
    expect(urlForLog('mailto:someone@example.com')).toBe('(url)');
  });
});
