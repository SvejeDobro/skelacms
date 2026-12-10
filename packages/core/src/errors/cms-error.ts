import type { ErrorCode } from './error-codes.ts';

export interface CmsErrorOptions {
  /** Structured data about the failure. It must be writable as JSON and hold no secret. */
  readonly details?: Readonly<Record<string, unknown>>;
  /**
   * The error this one came from. An error that may carry a secret is never
   * passed on as it arrived: see `withoutSecrets`.
   */
  readonly cause?: unknown;
}

/**
 * The base class of every error the core throws on purpose
 * (plan repository, ADR 0048).
 *
 * The contract is the code. Neither the message nor the details ever hold a
 * password, a token or a connection string with a password in it.
 */
export class CmsError extends Error {
  override readonly name: string = 'CmsError';
  /** A code from the catalogue. Public API. */
  readonly code: ErrorCode;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(code: ErrorCode, message: string, options: CmsErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = code;
    this.details = options.details;
  }
}
