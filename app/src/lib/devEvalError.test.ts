import { describe, expect, it } from 'vitest';
import { formatEvalError } from './devEvalError.js';

describe('formatEvalError', () => {
  it('keeps the message and the stack of an error', () => {
    const error = new TypeError('cause');
    error.stack = 'at here:1';
    expect(formatEvalError(error, 100)).toEqual({
      ok: false,
      message: 'TypeError: cause',
      stack: 'at here:1',
      truncated: false,
    });
  });

  it('describes a thrown value that is not an error', () => {
    expect(formatEvalError('plain', 100)).toEqual({ ok: false, message: 'plain', stack: null, truncated: false });
    const unreadable = {
      toString() {
        throw new Error('no');
      },
    };
    expect(formatEvalError(unreadable, 100).message).toBe('[Unreadable]');
  });

  it('cuts the message and the stack to one shared cap and says so', () => {
    const error = new Error('x'.repeat(10));
    error.stack = 'y'.repeat(10);
    expect(formatEvalError(error, 20)).toMatchObject({ message: 'Error: xxxxxxxxxx', stack: 'yyy', truncated: true });
    expect(formatEvalError(error, 8)).toMatchObject({ message: 'Error: x', stack: '', truncated: true });
    // Never half of a surrogate pair
    expect(formatEvalError('a😀', 2)).toMatchObject({ message: 'a', truncated: true });
  });
});
