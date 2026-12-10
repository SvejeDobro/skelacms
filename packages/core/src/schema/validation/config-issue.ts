import type { ErrorCode } from '../../errors/error-codes.ts';

/**
 * One thing that is wrong with a collection definition
 * (plan repository, ADR 0041). The validator reports every issue it finds,
 * not only the first.
 */
export interface ConfigIssue {
  /** The collection's name. */
  readonly collection: string;
  /** Path to the offending option, for example `fields.slug.from`. */
  readonly path: string;
  /** Stable code. Tools and tests match on it, never on the message. */
  readonly code: ErrorCode;
  /** For people. It names the valid values where there are any. */
  readonly message: string;
}
