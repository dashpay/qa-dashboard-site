import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REQUEST_ATTEMPTS, REQUEST_DEADLINE_MS, withDeadline } from './deadline';

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const never = () => new Promise<string>(() => {});

describe('withDeadline', () => {
  it('returns an answer that arrives in time, leaving no timer behind', async () => {
    await expect(withDeadline(async () => 'ok')).resolves.toBe('ok');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('asks again when a request never settles', async () => {
    const request = vi.fn<() => Promise<string>>().mockImplementationOnce(never).mockResolvedValue('ok');
    const result = withDeadline(request);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS);
    await expect(result).resolves.toBe('ok');
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('gives up after the last attempt', async () => {
    const request = vi.fn(never);
    const result = expect(withDeadline(request)).rejects.toThrow('did not answer');
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS * REQUEST_ATTEMPTS);
    await result;
    expect(request).toHaveBeenCalledTimes(REQUEST_ATTEMPTS);
  });

  it('passes a refusal straight through, without asking again', async () => {
    const request = vi.fn(async () => {
      throw new Error('refused');
    });
    await expect(withDeadline(request)).rejects.toThrow('refused');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
