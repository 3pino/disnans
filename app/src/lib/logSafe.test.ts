import { describe, expect, it } from 'vitest';
import { AppError } from './errors';
import { commandErrorForLog, errorForLog, numbered, urlForLog } from './logSafe';
import { MediaError } from './media/errors';
import { ConnectionError } from './transport/http';
import { HttpError } from './transport/httpError';

/** Code as a plugin runs it: a script with the plugin's source URL */
const fromPluginCode = <T>(body: string, ...args: unknown[]): T =>
  new Function('a', 'b', `${body}\n//# sourceURL=disnans-plugin://sample/main.js`)(...args) as T;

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

  it('keeps the message of the app\'s own errors and of Svelte\'s', () => {
    expect(errorForLog(new AppError('接続先を保存できませんでした'))).toBe('AppError: 接続先を保存できませんでした');
    expect(errorForLog(new ConnectionError('network', 'サーバーに接続できませんでした'))).toBe(
      'ConnectionError: サーバーに接続できませんでした',
    );
    expect(errorForLog(new MediaError('busy', '他の機能が画面を取得しています'))).toBe('MediaError code=busy: 他の機能が画面を取得しています');
    expect(errorForLog(new Error('https://svelte.dev/e/effect_update_depth_exceeded'))).toBe(
      'Error: https://svelte.dev/e/effect_update_depth_exceeded',
    );
    expect(errorForLog(new Error('https://svelte.dev/e/x secret draft'))).toBe('Error');
  });

  it('writes only the kind of an error that plugin code made', () => {
    const thrown = fromPluginCode<Error>('return new TypeError(a)', 'secret draft');
    expect(errorForLog(thrown)).toBe('TypeError');
    // Also when it passes for one of the app's errors by name
    expect(errorForLog(fromPluginCode('return Object.assign(new Error(a), { name: "MediaError", code: "x" })', 'secret draft'))).toBe(
      'MediaError code=x',
    );
    // The app's own errors keep their text also when a plugin's call led to them
    expect(errorForLog(fromPluginCode('return new a(b)', AppError, '部品が何も描きませんでした'))).toBe(
      'AppError: 部品が何も描きませんでした',
    );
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

describe('numbered', () => {
  it('gives each line its own number', () => {
    const [first, second] = [numbered('[chat] link: a'), numbered('[chat] link: a')];
    expect(first).toMatch(/^\[chat\] link: a #\d+$/);
    expect(Number(second.split('#')[1])).toBe(Number(first.split('#')[1]) + 1);
  });
});

describe('urlForLog', () => {
  it('drops user, password, query and fragment', () => {
    expect(urlForLog('http://user:password@host:8100/disnans?token=abc#x')).toBe('http://host:8100/disnans');
    expect(urlForLog('not a url')).toBe('(url)');
    expect(urlForLog('mailto:someone@example.com')).toBe('(url)');
  });
});
