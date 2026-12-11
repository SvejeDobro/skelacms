import { DEFINE, definitionsIn, parseDefinitionSource } from './parse-definition-source.ts';

/**
 * Whether a file defines a collection: whether a statement of it is
 * `name = defineCollection(...)`. For finding definition files that the
 * project configuration does not import (plan repository, ADR 0093). A
 * file that only mentions the name, in a comment or inside a function, is
 * not one.
 *
 * Nothing is read from disk, imported or executed.
 */
export function definesCollection(text: string): boolean {
  // Most files of a project never mention it, and parsing is the slow part.
  if (!text.includes(DEFINE)) return false;
  const { sourceFile } = parseDefinitionSource(text);
  return sourceFile.statements.some((statement) => definitionsIn(statement).length > 0);
}
