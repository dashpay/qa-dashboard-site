// Turning whatever a read threw into an `Error` with a readable message.

/**
 * The SDK throws `WasmSdkError` objects. They are not `Error`s and have no
 * `toString`, so `String(err)` is "[object Object]": the text is in `message`.
 */
export function toError(thrown: unknown): Error {
  if (thrown instanceof Error) return thrown;
  if (typeof thrown === 'object' && thrown !== null) {
    const { name, message } = thrown as { name?: unknown; message?: unknown };
    if (typeof message === 'string' && message) {
      const kind = typeof name === 'string' && name ? `${name}: ` : '';
      return new Error(`${kind}${message}`, { cause: thrown });
    }
  }
  return new Error(String(thrown), { cause: thrown });
}
