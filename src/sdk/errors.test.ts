import { describe, expect, it } from 'vitest';
import { toError } from './errors';
import { scanPages } from './scan';

/** Like the SDK's error: getters on the prototype, and not an `Error`. */
class SdkError {
  get name() {
    return 'DapiClientError';
  }
  get message() {
    return 'no available addresses';
  }
}

describe('toError', () => {
  it('should keep an Error as it is', () => {
    const err = new Error('offline');
    expect(toError(err)).toBe(err);
  });

  it('should read the kind and message of an SDK error', () => {
    expect(toError(new SdkError()).message).toBe('DapiClientError: no available addresses');
  });

  it('should show a thrown string', () => {
    expect(toError('refused').message).toBe('refused');
  });

  it('should keep the message of an SDK error that ends a scan', async () => {
    const scan = await scanPages(() => Promise.reject(new SdkError()));
    expect(scan.error?.message).toBe('DapiClientError: no available addresses');
  });
});
