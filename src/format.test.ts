import { describe, expect, it } from 'vitest';
import { formatElapsed, identityName } from './format';

describe('identityName', () => {
  const names = new Map([['abcdefghij', 'qadroid.dash']]);
  const labels = new Map([
    ['abcdefghij', 'contract owner'],
    ['klmnopqrst', 'ci runner'],
  ]);

  it('prefers the DPNS name, then the admin label, then a short id', () => {
    expect(identityName('abcdefghij', names, labels)).toBe('qadroid.dash');
    expect(identityName('klmnopqrst', names, labels)).toBe('ci runner');
    expect(identityName('uvwxyz1234', names, labels)).toBe('uvwxy…');
    expect(identityName(undefined, names, labels)).toBe('—');
  });
});

describe('formatElapsed', () => {
  it('counts seconds, minutes and hours, never below zero', () => {
    expect(formatElapsed(-5_000)).toBe('0s');
    expect(formatElapsed(42_500)).toBe('42s');
    expect(formatElapsed(62_000)).toBe('1m 02s');
    expect(formatElapsed(3 * 3_600_000 + 5 * 60_000 + 9_000)).toBe('3h 05m 09s');
  });
});
