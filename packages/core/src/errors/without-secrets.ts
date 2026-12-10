const REDACTED = '***';

function scrub(text: string, secrets: readonly string[]): string {
  let result = text;
  for (const secret of secrets) {
    if (secret !== '') result = result.replaceAll(secret, REDACTED);
  }
  return result;
}

/** Removes every occurrence of the secrets from a text. */
export function textWithoutSecrets(text: string, secrets: readonly string[]): string {
  return scrub(text, secrets);
}

/**
 * Makes a copy of an error that is safe to keep as a `cause` and to log
 * (plan repository, ADR 0048).
 *
 * An error from a driver or a parser can carry a secret in a property of its
 * own: Node's `ERR_INVALID_URL` keeps the whole URL in `input`. The copy has
 * the name, the message, the code and the stack, with the secrets removed
 * from each, and no other property.
 */
export function withoutSecrets(error: unknown, secrets: readonly string[]): Error {
  if (!(error instanceof Error)) {
    return new Error(scrub(String(error), secrets));
  }
  const copy = new Error(scrub(error.message, secrets));
  Object.defineProperty(copy, 'name', { value: error.name, configurable: true, writable: true });
  if (error.stack !== undefined) copy.stack = scrub(error.stack, secrets);
  const code: unknown = (error as { code?: unknown }).code;
  if (typeof code === 'string') {
    Object.defineProperty(copy, 'code', { value: scrub(code, secrets), enumerable: true });
  }
  return copy;
}
