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

  it('stops at once when aborted: no timer left, no further attempt', async () => {
    const controller = new AbortController();
    const request = vi.fn(never);
    const result = expect(withDeadline(request, { signal: controller.signal })).rejects.toThrow(/abort/i);
    await vi.advanceTimersByTimeAsync(1_000);
    controller.abort();
    await result;
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(REQUEST_DEADLINE_MS * REQUEST_ATTEMPTS);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('ignores an answer that arrives after the abort', async () => {
    const controller = new AbortController();
    let answer: (value: string) => void = () => {};
    const result = withDeadline(() => new Promise<string>((resolve) => (answer = resolve)), {
      signal: controller.signal,
    });
    const settled = expect(result).rejects.toThrow(/abort/i);
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    answer('late');
    await settled;
  });

  it('asks nothing when already aborted', async () => {
    const request = vi.fn(async () => 'ok');
    await expect(withDeadline(request, { signal: AbortSignal.abort() })).rejects.toThrow(/abort/i);
    expect(request).not.toHaveBeenCalled();
  });

  it('starts the deadline only once the request is admitted', async () => {
    const pacer = { admit: () => new Promise<void>((resolve) => setTimeout(resolve, 45_000)) };
    const request = vi.fn(async () => 'ok');
    const result = withDeadline(request, { pacer });
    await vi.advanceTimersByTimeAsync(45_000);
    await expect(result).resolves.toBe('ok');
    expect(request).toHaveBeenCalledTimes(1);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('passes a refusal straight through, without asking again', async () => {
    const request = vi.fn(async () => {
      throw new Error('refused');
    });
    await expect(withDeadline(request)).rejects.toThrow('refused');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
