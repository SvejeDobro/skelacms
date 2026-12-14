import type {
  CollectionDescription,
  FieldDescription,
  OptionDescription,
  ProjectDescription,
} from '@skelacms/core';
import { describe, expect, expectTypeOf, test } from 'vitest';

import {
  type Checks,
  COLLECTION_CHECKS,
  FIELD_CHECKS,
  OPTION_CHECKS,
  PROJECT_CHECKS,
} from './read-response.ts';

// The checks of a description have exactly the members of the types of the
// core (plan repository, ADR 0128, 0134). The compiler holds that; these
// tests show that it does, so the rule cannot be lost in a refactoring.

describe('the checks of a description follow the types of the core', () => {
  test('each list has exactly the members of its type', () => {
    expectTypeOf<keyof typeof PROJECT_CHECKS>().toEqualTypeOf<keyof ProjectDescription>();
    expectTypeOf<keyof typeof COLLECTION_CHECKS>().toEqualTypeOf<keyof CollectionDescription>();
    expectTypeOf<keyof typeof FIELD_CHECKS>().toEqualTypeOf<keyof FieldDescription>();
    expectTypeOf<keyof typeof OPTION_CHECKS>().toEqualTypeOf<keyof OptionDescription>();
  });

  test('a member the core adds does not compile until it has a check, optional or not', () => {
    interface WithMore extends FieldDescription {
      readonly readOnly: boolean;
      readonly description?: string;
    }

    // @ts-expect-error "readOnly" and "description" have no check.
    const missing: Checks<WithMore> = FIELD_CHECKS;
    const complete: Checks<WithMore> = {
      ...FIELD_CHECKS,
      readOnly: () => true,
      description: () => true,
    };

    expect(Object.keys(complete)).toHaveLength(Object.keys(missing).length + 2);
  });

  test('a check for a member the core does not have does not compile', () => {
    const more = {
      ...OPTION_CHECKS,
      // @ts-expect-error "hint" is no member of an option.
      hint: () => true,
    } satisfies Checks<OptionDescription>;

    expect(Object.keys(more)).toContain('hint');
  });

  test('at run time the lists are what the types say', () => {
    expect(Object.keys(PROJECT_CHECKS).sort()).toEqual(['collections', 'defaultLocale', 'locales']);
    expect(Object.keys(COLLECTION_CHECKS).sort()).toEqual([
      'defaultSort',
      'drafts',
      'fields',
      'labels',
      'name',
      'titleField',
    ]);
    expect(Object.keys(FIELD_CHECKS).sort()).toEqual([
      'filterable',
      'from',
      'label',
      'localized',
      'maxLength',
      'multiline',
      'name',
      'options',
      'private',
      'required',
      'sortable',
      'type',
    ]);
    expect(Object.keys(OPTION_CHECKS).sort()).toEqual(['label', 'value']);
  });
});
