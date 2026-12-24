import { describe, expect, it } from 'vitest';
import { bindSelection, toggleSelection } from './selection';

describe('bindSelection', () => {
  it('binds a link without an app to the app that resolved', () => {
    expect(bindSelection({ testId: 'DC-11d', app: null }, 'AppA')).toEqual({ testId: 'DC-11d', app: 'AppA' });
  });

  it('clears a selection when another app is shown', () => {
    expect(bindSelection({ testId: 'DC-11d', app: 'AppA' }, 'AppB')).toBeNull();
  });

  it('keeps the same object while the app is unchanged or not known yet', () => {
    const selected = { testId: 'DC-11d', app: 'AppA' };
    expect(bindSelection(selected, 'AppA')).toBe(selected);
    expect(bindSelection(selected, null)).toBe(selected);
    expect(bindSelection(null, 'AppA')).toBeNull();
  });
});

describe('toggleSelection', () => {
  it('opens a row, and closes only that app\'s test', () => {
    const open = toggleSelection(null, 'AppA', 'DC-11d');
    expect(open).toEqual({ testId: 'DC-11d', app: 'AppA' });
    expect(toggleSelection(open, 'AppA', 'DC-11d')).toBeNull();
    expect(toggleSelection(open, 'AppB', 'DC-11d')).toEqual({ testId: 'DC-11d', app: 'AppB' });
  });

  it('works for a contract without apps', () => {
    const open = toggleSelection(null, undefined, 'A');
    expect(toggleSelection(open, undefined, 'A')).toBeNull();
  });
});
