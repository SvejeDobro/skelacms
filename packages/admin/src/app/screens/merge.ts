import type { FieldDescription } from '@skelacms/sdk';

import type { FormValues } from './form-state.ts';

// What changed between the document a form was loaded with and the one
// the server has now (plan repository, ADR 0135). The server names the
// current version and nothing else; the admin works the rest out here,
// field by field, in the locale of the form. Nothing here saves anything.

/** Who changed a field since the form was loaded. */
export type ChangedBy = 'mine' | 'theirs' | 'both';

export interface FieldDifference {
  readonly name: string;
  readonly by: ChangedBy;
  /** The value the form was loaded with. */
  readonly base: string;
  /** The value the server has now. */
  readonly theirs: string;
  /** The value in the form. */
  readonly mine: string;
}

/**
 * The fields that differ, in the order of the form. A field nobody
 * changed is not in the list, and neither is one both changed to the same
 * value: there is nothing to choose and nothing to save.
 */
export function differencesOf(
  base: FormValues,
  theirs: FormValues,
  mine: FormValues,
  fields: readonly FieldDescription[],
): FieldDifference[] {
  const differences: FieldDifference[] = [];
  for (const { name } of fields) {
    const values = { base: base[name] ?? '', theirs: theirs[name] ?? '', mine: mine[name] ?? '' };
    const byMe = values.mine !== values.base;
    const byThem = values.theirs !== values.base;
    if (values.mine === values.theirs || (!byMe && !byThem)) continue;
    differences.push({ name, by: byMe && byThem ? 'both' : byMe ? 'mine' : 'theirs', ...values });
  }
  return differences;
}

/** Which value the editor chose for a field both changed, by the name of the field. */
export type Choices = Readonly<Record<string, 'mine' | 'theirs'>>;

/** The fields both changed for which the editor has not chosen yet. */
export function unchosen(differences: readonly FieldDifference[], choices: Choices): string[] {
  return differences
    .filter(({ name, by }) => by === 'both' && !Object.hasOwn(choices, name))
    .map(({ name }) => name);
}

/**
 * The values of the form after the merge: the document as the server has
 * it now, with the editor's value in every field only the editor changed
 * and the chosen value in every field both changed.
 *
 * @throws Error when a field both changed has no choice: a caller asks `unchosen` first
 */
export function mergedValues(
  theirs: FormValues,
  differences: readonly FieldDifference[],
  choices: Choices,
): FormValues {
  const merged: Record<string, string> = { ...theirs };
  for (const difference of differences) {
    if (difference.by === 'mine') merged[difference.name] = difference.mine;
    if (difference.by === 'both') {
      const choice = Object.hasOwn(choices, difference.name) ? choices[difference.name] : undefined;
      if (choice === undefined) throw new Error(`No value was chosen for "${difference.name}".`);
      merged[difference.name] = choice === 'mine' ? difference.mine : difference.theirs;
    }
  }
  return merged;
}
