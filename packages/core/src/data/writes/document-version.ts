import type { WriteProblem } from './check-write.ts';

/** Which document an operation changes, and the version it was based on. */
export interface DocumentVersion {
  readonly id: string;
  /** The `_version` the caller last read. There is no way to save or to publish without it. */
  readonly version: number;
}

/** The largest value of the column `_version`, an `integer`. */
const MAX_VERSION = 2_147_483_647;

/**
 * The problem with what was sent as a version, or nothing when it could be
 * one. What arrives came from a request, whatever the types say.
 */
export function versionProblem(version: unknown, operation: string): WriteProblem | undefined {
  if (
    typeof version === 'number' &&
    Number.isInteger(version) &&
    version >= 1 &&
    version <= MAX_VERSION
  ) {
    return undefined;
  }
  return {
    field: '_version',
    rule: 'version',
    message: `${operation} names the version it was based on, a whole number from 1 up.`,
  };
}
