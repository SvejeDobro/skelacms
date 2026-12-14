import { readFileSync } from 'node:fs';

import type { ConfigProblem } from '@skelacms/core';

import { checkSourceText } from './check-source-text.ts';

/**
 * Checks a collection definition file on disk. This is the only function of
 * the validator that touches the file system; the schema builder calls
 * `checkSourceText` with the text it is about to write.
 */
export function checkSourceFile(filePath: string): ConfigProblem[] {
  return checkSourceText(readFileSync(filePath, 'utf8'), filePath);
}
