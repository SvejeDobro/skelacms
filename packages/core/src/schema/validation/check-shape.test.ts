import { describe, expect, test } from 'vitest';

import { validateCollections } from './validate-collections.ts';

// The shape check is tested through validateCollections, the way callers use
// it. The definitions here are plain objects on purpose: they stand for a
// definition that reached the validator without passing the compiler.

const options = { locales: ['hr', 'en'] };

function collection(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    id: 'col_aaaaaaaa',
    name: 'notes',
    labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
    drafts: true,
    fields: { title: { id: 'fld_aaaaaaab', type: 'text' } },
    ...overrides,
  };
}

function found(...collections: unknown[]): string[] {
  return validateCollections(collections, options).map(
    (problem) => `${problem.path}: ${problem.code}`,
  );
}

describe('options of a collection', () => {
  test('a misspelled option is reported with the options that exist', () => {
    const problems = validateCollections([collection({ titelField: 'title' })], options);

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      collection: 'notes',
      path: 'titelField',
      code: 'CONFIG_UNKNOWN_OPTION',
    });
    expect(problems[0]?.message).toContain(
      '"titelField" is not an option of a collection. Did you mean "titleField"? Options: ',
    );
    expect(problems[0]?.message).toContain('"drafts"');
  });

  test('a missing option', () => {
    const withoutDrafts = Object.fromEntries(
      Object.entries(collection()).filter(([option]) => option !== 'drafts'),
    );
    const problems = validateCollections([withoutDrafts], options);

    expect(problems).toEqual([
      {
        collection: 'notes',
        path: 'drafts',
        code: 'CONFIG_MISSING_OPTION',
        message: '"drafts" is missing. It must be true or false.',
      },
    ]);
  });

  test.each([
    [{ drafts: 'yes' }, 'drafts', 'Must be true or false. Got "yes".'],
    [{ schemaVersion: '1' }, 'schemaVersion', 'Must be a number. Got "1".'],
    [{ id: 'aaaaaaaa' }, 'id', 'Must be an id that starts with "col_". Got "aaaaaaaa".'],
    [
      { versions: true },
      'versions',
      'Must be false, or an object such as { keep: { count: 50, days: 365 } }. Got true.',
    ],
    [
      { defaultSort: [{ field: 'title', direction: 'up' }] },
      'defaultSort[0].direction',
      'Must be "asc" or "desc". Got "up".',
    ],
    [
      { labels: { singular: { en: 5 }, plural: {} } },
      'labels.singular.en',
      'The value 5 is not valid here: it must be string.',
    ],
  ])('%j has a value of the wrong kind', (overrides, path, message) => {
    expect(validateCollections([collection(overrides)], options)).toEqual([
      { collection: 'notes', path, code: 'CONFIG_INVALID_OPTION_VALUE', message },
    ]);
  });

  test('a collection whose own options are malformed is not checked further', () => {
    // Without the shape problem, the title field would be reported as not required.
    expect(found(collection({ drafts: 'yes', titleField: 'title' }))).toEqual([
      'drafts: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test('a collection without a usable name is reported by its position', () => {
    const problems = validateCollections([collection(), collection({ name: 5 })], options);

    expect(problems.map((problem) => problem.collection)).toEqual(['(collection 2)']);
  });
});

describe('options of a field', () => {
  test('a misspelled option names the options of that field type', () => {
    const problems = validateCollections(
      [collection({ fields: { title: { id: 'fld_aaaaaaab', type: 'text', requried: true } } })],
      options,
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      path: 'fields.title.requried',
      code: 'CONFIG_UNKNOWN_OPTION',
    });
    expect(problems[0]?.message).toContain(
      '"requried" is not an option of a field of type "text". Did you mean "required"? Options: ',
    );
    expect(problems[0]?.message).toContain('"maxLength"');
  });

  test('an unknown option that is close to nothing gets no suggestion', () => {
    const problems = validateCollections(
      [collection({ fields: { title: { id: 'fld_aaaaaaab', type: 'text', placeholder: 'x' } } })],
      options,
    );

    expect(problems[0]?.message).toContain(
      '"placeholder" is not an option of a field of type "text". Options: ',
    );
    expect(problems[0]?.message).not.toContain('Did you mean');
  });

  test('an option of another field type is unknown here', () => {
    expect(
      found(
        collection({
          fields: {
            status: {
              id: 'fld_aaaaaaab',
              type: 'enum',
              options: [{ value: 'idea' }],
              defaultFrom: 'uuid',
            },
          },
        }),
      ),
    ).toEqual(['fields.status.defaultFrom: CONFIG_UNKNOWN_OPTION']);
  });

  test.each([
    [{ maxLength: '200' }, 'fields.title.maxLength', 'Must be a number. Got "200".'],
    [{ required: 'yes' }, 'fields.title.required', 'Must be true, false or "always". Got "yes".'],
    [{ defaultFrom: 'now' }, 'fields.title.defaultFrom', 'Must be "uuid". Got "now".'],
    [
      { unique: { scope: ['site'] } },
      'fields.title.unique',
      'Must be true, or an object such as { scope: ["locale"] }. Got {"scope":["site"]}.',
    ],
    [
      { label: 'Title' },
      'fields.title.label',
      'Must be an object of texts keyed by locale, for example { en: "Title" }. Got "Title".',
    ],
  ])('%j has a value of the wrong kind', (fieldOptions, path, message) => {
    const problems = validateCollections(
      [collection({ fields: { title: { id: 'fld_aaaaaaab', type: 'text', ...fieldOptions } } })],
      options,
    );

    expect(problems).toEqual([
      { collection: 'notes', path, code: 'CONFIG_INVALID_OPTION_VALUE', message },
    ]);
  });

  test('a missing required option of a field type', () => {
    expect(found(collection({ fields: { slug: { id: 'fld_aaaaaaab', type: 'slug' } } }))).toEqual([
      'fields.slug.from: CONFIG_MISSING_OPTION',
    ]);
  });

  test('a field without a type, with an unknown type, or that is not an object', () => {
    expect(
      found(
        collection({
          fields: {
            first: { id: 'fld_aaaaaaab' },
            second: { id: 'fld_aaaaaaac', type: 'combinations' },
            third: { id: 'fld_aaaaaaad', type: 5 },
            fourth: 'text',
            fifth: null,
          },
        }),
      ),
    ).toEqual([
      'fields.first.type: CONFIG_MISSING_OPTION',
      'fields.second.type: CONFIG_UNKNOWN_FIELD_TYPE',
      'fields.third.type: CONFIG_UNKNOWN_FIELD_TYPE',
      'fields.fourth: CONFIG_INVALID_OPTION_VALUE',
      'fields.fifth: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test('a malformed field does not hide the problems of the others', () => {
    expect(
      found(
        collection({
          titleField: 'heading',
          fields: {
            title: { id: 'fld_aaaaaaab', type: 'text', maxLength: '200' },
            slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', localized: true },
            status: { id: 'fld_aaaaaaad', type: 'enum', options: [] },
          },
        }),
      ),
    ).toEqual([
      'fields.title.maxLength: CONFIG_INVALID_OPTION_VALUE',
      'titleField: CONFIG_UNKNOWN_FIELD',
      'fields.status.options: CONFIG_ENUM_WITHOUT_OPTIONS',
    ]);
  });

  test('a rule that depends on a malformed field is skipped, not guessed', () => {
    // The slug's source exists but is malformed, so nothing is said about the slug.
    expect(
      found(
        collection({
          fields: {
            title: { id: 'fld_aaaaaaab', type: 'text', localized: 'yes' },
            slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', localized: true },
          },
        }),
      ),
    ).toEqual(['fields.title.localized: CONFIG_INVALID_OPTION_VALUE']);
  });
});

describe('anything at all can be passed in', () => {
  const garbage: unknown[] = [
    null,
    undefined,
    0,
    'articles',
    true,
    [],
    {},
    () => 1,
    Symbol('collection'),
    { fields: null },
    { fields: [] },
    { fields: { title: [] } },
    { name: {}, fields: { title: { type: {} } } },
    collection({ fields: 'none' }),
    collection({ labels: null }),
    collection({ search: { fields: [null] } }),
    collection({ defaultSort: 'title' }),
    collection({ fields: { status: { id: 'fld_aaaaaaab', type: 'enum', options: [null] } } }),
    collection({ fields: { title: { id: 5, type: 'text', unique: { scope: 'locale' } } } }),
    Object.create(null),
    new Date(),
  ];

  test.each(garbage.map((value, index) => [index, value] as const))(
    'input %i is reported, and nothing throws',
    (_index, value) => {
      const problems = validateCollections([value], options);

      expect(problems.length).toBeGreaterThan(0);
      for (const problem of problems) {
        expect(problem.code).toMatch(/^CONFIG_/);
        expect(problem.message).not.toBe('');
      }
    },
  );

  test('a field name that every object has does not confuse the check', () => {
    expect(
      found(collection({ fields: { constructor: { id: 'fld_aaaaaaab', type: 'text' } } })),
    ).toEqual(['fields.constructor: CONFIG_RESERVED_NAME']);
  });
});
