import type { ErrorCode } from '../../errors/error-codes.ts';

/**
 * One thing that is wrong with a collection definition
 * (plan repository, ADR 0041). The validator reports every problem it finds,
 * not only the first.
 */
/** A place in a definition file. Lines and columns start at 1. */
export interface SourcePosition {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface ConfigProblem {
  /** The collection's name. */
  readonly collection: string;
  /** Path to the offending option, for example `fields.slug.from`. */
  readonly path: string;
  /** Stable code. Tools and tests match on it, never on the message. */
  readonly code: ErrorCode;
  /** For people. It names the valid values where there are any. */
  readonly message: string;
  /**
   * Where in the file the problem is. Only the source check knows it; a
   * value has no position.
   */
  readonly position?: SourcePosition;
}
