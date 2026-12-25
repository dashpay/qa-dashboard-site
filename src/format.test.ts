import { describe, expect, it } from 'vitest';
import { formatElapsed, formatSpan, identityName } from './format';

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

describe('formatSpan', () => {
  const at = (day: number, hour = 0, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();

  it('names a stretch within one day by its day and its times', () => {
    expect(formatSpan(at(24, 9), at(24, 9, 15), 'en-US')).toBe('Dec 24, 09:00 AM to 09:15 AM');
  });

  it('names the day of a stretch that ends at the midnight after it', () => {
    expect(formatSpan(at(24, 16), at(25), 'en-US')).toBe('Dec 24, 04:00 PM to 12:00 AM');
  });

  it('names whole days by their dates, the last one included', () => {
    expect(formatSpan(at(24), at(25), 'en-US')).toBe('Dec 24');
    expect(formatSpan(at(23), at(25), 'en-US')).toBe('Dec 23 to Dec 24');
  });

  it('gives both days of a stretch across midnight', () => {
    expect(formatSpan(at(24, 23), at(25, 1), 'en-US')).toBe('Dec 24, 11:00 PM to Dec 25, 01:00 AM');
  });
});
