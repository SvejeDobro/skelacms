import type { ConfigProblem } from '@skelacms/core';

import { readDefinitionText } from './read-definition-text.ts';

/**
 * Checks the source of one collection definition file (plan repository,
 * ADR 0041): it must be written with literals only, so that the schema
 * builder can edit it and tools can read it without running it.
 *
 * This is the reading of the definition with the value left out. The two
 * share one traversal, so the check accepts exactly what can be read.
 *
 * Returns every problem found, each with its position in the file. An empty
 * array means the file is valid. Nothing is read from disk and nothing is
 * executed.
 *
 * @param text     the content of the file
 * @param fileName the name to report positions under
 */
export function checkSourceText(text: string, fileName: string): ConfigProblem[] {
  return readDefinitionText(text, fileName).problems;
}
