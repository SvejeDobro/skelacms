import type {
  CollectionDescription,
  FieldDescriptionByType,
  OptionDescription,
  ProjectDescription,
} from '@skelacms/core';
import { describe, expect, expectTypeOf, test } from 'vitest';

import { type Checks, OPTION_CHECKS } from './checks.ts';
import { DESCRIPTION_PARTS } from './field-types/description-parts.ts';
import { COLLECTION_CHECKS, PROJECT_CHECKS } from './read-response.ts';

// The checks of a description have exactly the members of the types of the
// core (plan repository, ADR 0128, 0134). The compiler holds that; these
// tests show that it does, so the rule cannot be lost in a refactoring.

describe('the checks of a description follow the types of the core', () => {
  test('each list has exactly the members of its type', () => {
    expectTypeOf<keyof typeof PROJECT_CHECKS>().toEqualTypeOf<keyof ProjectDescription>();
    expectTypeOf<keyof typeof COLLECTION_CHECKS>().toEqualTypeOf<keyof CollectionDescription>();
    expectTypeOf<keyof typeof OPTION_CHECKS>().toEqualTypeOf<keyof OptionDescription>();
  });

  test('the checks of a field type have exactly the members of its description', () => {
    type Members<Type extends keyof FieldDescriptionByType> = keyof FieldDescriptionByType[Type];

    expectTypeOf<keyof typeof DESCRIPTION_PARTS.text.checks>().toEqualTypeOf<Members<'text'>>();
    expectTypeOf<keyof typeof DESCRIPTION_PARTS.slug.checks>().toEqualTypeOf<Members<'slug'>>();
    expectTypeOf<keyof typeof DESCRIPTION_PARTS.enum.checks>().toEqualTypeOf<Members<'enum'>>();
    expectTypeOf<keyof typeof DESCRIPTION_PARTS.date.checks>().toEqualTypeOf<Members<'date'>>();
  });

  test('a member the core adds does not compile until it has a check, optional or not', () => {
    type WithMore = FieldDescriptionByType['enum'] & {
      readonly readOnly: boolean;
      readonly description?: string;
    };

    // @ts-expect-error "readOnly" and "description" have no check.
    const missing: Checks<WithMore> = DESCRIPTION_PARTS.enum.checks;
    const complete: Checks<WithMore> = {
      ...DESCRIPTION_PARTS.enum.checks,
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
    expect(Object.keys(PROJECT_CHECKS).sort()).toEqual([
      'collections',
      'defaultLocale',
      'locales',
      'timeZone',
    ]);
    expect(Object.keys(COLLECTION_CHECKS).sort()).toEqual([
      'defaultSort',
      'delivery',
      'drafts',
      'fields',
      'labels',
      'name',
      'titleField',
    ]);
    const every = [
      'filterable',
      'hasDefault',
      'label',
      'localized',
      'name',
      'private',
      'required',
      'sortable',
    ];
    const membersOf = (type: keyof typeof DESCRIPTION_PARTS): string[] =>
      Object.keys(DESCRIPTION_PARTS[type].checks).sort();
    expect(membersOf('text')).toEqual([...every, 'maxLength', 'multiline', 'type'].sort());
    expect(membersOf('slug')).toEqual([...every, 'from', 'maxLength', 'type'].sort());
    expect(membersOf('enum')).toEqual([...every, 'multiple', 'options', 'type'].sort());
    expect(membersOf('date')).toEqual([...every, 'type'].sort());
    expect(membersOf('datetime')).toEqual([...every, 'type'].sort());
    expect(membersOf('integer')).toEqual([...every, 'max', 'min', 'type'].sort());
    expect(membersOf('decimal')).toEqual(
      [...every, 'max', 'min', 'precision', 'scale', 'type'].sort(),
    );
    expect(membersOf('boolean')).toEqual([...every, 'type'].sort());
    expect(Object.keys(OPTION_CHECKS).sort()).toEqual(['label', 'value']);
  });
});
