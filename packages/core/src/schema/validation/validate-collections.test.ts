import { describe, expect, test } from 'vitest';

import { articles } from '../../testing/collections/articles/collection.ts';
import type { CollectionDefinition } from '../collection-definition.ts';
import type { FieldDefinition, FieldDefinitions } from '../field-definition.ts';
import {
  isValidName,
  RESERVED_COLLECTION_NAMES,
  RESERVED_FIELD_NAMES,
  toSnakeCase,
} from './identifiers.ts';
import { checkComposites } from './check-composites.ts';
import { validateCollections } from './validate-collections.ts';

const options = { locales: ['hr', 'en'] };

/** A valid collection, with the given parts replaced. */
function collection(overrides: Partial<CollectionDefinition> = {}): CollectionDefinition {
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

/** A valid collection with the given fields. */
function withFields(fields: FieldDefinitions): CollectionDefinition {
  return collection({ fields });
}

/** A field as it could arrive from code that did not pass the compiler. */
function untyped(field: Record<string, unknown>): FieldDefinition {
  return field as unknown as FieldDefinition;
}

/** The problems as "path: CODE", which is what a test should match on. */
function found(...collections: CollectionDefinition[]): string[] {
  return validateCollections(collections, options).map(
    (problem) => `${problem.path}: ${problem.code}`,
  );
}

describe('valid definitions', () => {
  test('the articles collection of the prototype has no problems', () => {
    expect(validateCollections([articles], options)).toEqual([]);
  });

  test('no collections at all is valid', () => {
    expect(validateCollections([], options)).toEqual([]);
  });
});

describe('what a problem contains', () => {
  test('the collection, the path, a code and a message that names the valid values', () => {
    const problems = validateCollections(
      [collection({ name: 'notes', titleField: 'heading' })],
      options,
    );

    expect(problems).toEqual([
      {
        collection: 'notes',
        path: 'titleField',
        code: 'CONFIG_UNKNOWN_FIELD',
        message: 'There is no field named "heading". Fields of this collection: "title".',
      },
    ]);
  });

  test('every problem is reported, not only the first', () => {
    const problems = found(
      collection({
        id: 'col_short',
        titleField: 'heading',
        labels: { singular: { de: 'Notiz' }, plural: { en: 'Notes' } },
        fields: {
          title: { id: 'fld_aaaaaaab', type: 'text', minLength: 10, maxLength: 5 },
          slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'titel' },
        },
      }),
    );

    expect(problems).toEqual([
      'id: CONFIG_INVALID_ID',
      'labels.singular.de: CONFIG_UNKNOWN_LOCALE',
      'titleField: CONFIG_UNKNOWN_FIELD',
      'fields.title.minLength: CONFIG_MIN_ABOVE_MAX',
      'fields.slug.from: CONFIG_UNKNOWN_FIELD',
    ]);
  });
});

describe('collections', () => {
  test('a schemaVersion this code does not understand', () => {
    expect(found(collection({ schemaVersion: 2 as 1 }))).toEqual([
      'schemaVersion: CONFIG_UNSUPPORTED_SCHEMA_VERSION',
    ]);
  });

  test.each([
    'col_aaaaaaa',
    'col_aaaaaaaaa',
    'col_aaaaaaa1',
    'col_aaaaaaal',
    'col_AAAAAAAA',
    'col_',
  ])('the id "%s" does not have the exact shape', (id) => {
    expect(found(collection({ id: id as CollectionDefinition['id'] }))).toEqual([
      'id: CONFIG_INVALID_ID',
    ]);
  });

  test.each([
    'Notes',
    'my_notes',
    '_notes',
    'my-notes',
    '2notes',
    'notes__archive',
    '',
    'apiURLs',
    'blogRSS',
  ])('the name "%s" is not allowed', (name) => {
    expect(found(collection({ name }))).toEqual(['name: CONFIG_INVALID_NAME']);
  });

  test('a name whose locale table would have a name over 63 bytes is refused', () => {
    // PostgreSQL cuts a longer name without a word (ADR 0053). "__locales" takes 9.
    expect(found(collection({ name: 'a'.repeat(54) }))).toEqual([]);
    expect(found(collection({ name: 'a'.repeat(55) }))).toEqual(['name: CONFIG_NAME_TOO_LONG']);
    // An uppercase letter becomes an underscore and a letter.
    expect(found(collection({ name: `a${'Bc'.repeat(18)}` }))).toEqual([
      'name: CONFIG_NAME_TOO_LONG',
    ]);
  });

  test.each(RESERVED_COLLECTION_NAMES)('the name "%s" is reserved', (name) => {
    expect(found(collection({ name }))).toEqual(['name: CONFIG_RESERVED_NAME']);
  });

  test('the GraphQL root names and the names of the API itself are reserved', () => {
    expect(RESERVED_COLLECTION_NAMES).toEqual(
      expect.arrayContaining([
        'query',
        'mutation',
        'subscription',
        'auth',
        'graphql',
        'collections',
        'admin',
        'files',
      ]),
    );
  });

  test('a title field that a draft may leave empty', () => {
    const fields: FieldDefinitions = {
      title: { id: 'fld_aaaaaaab', type: 'text', required: true },
    };

    expect(found(collection({ titleField: 'title', fields }))).toEqual([
      'titleField: CONFIG_TITLE_FIELD_NOT_REQUIRED',
    ]);
    expect(
      found(
        collection({
          titleField: 'title',
          fields: { title: { id: 'fld_aaaaaaab', type: 'text', required: 'always' } },
        }),
      ),
    ).toEqual([]);
  });

  test('a search field that is not text', () => {
    const problems = validateCollections(
      [
        collection({
          search: {
            fields: [
              { field: 'title', weight: 'A' },
              { field: 'slug', weight: 'B' },
              { field: 'status', weight: 'C' },
              { field: 'publishedOn', weight: 'D' },
            ],
          },
          fields: {
            title: { id: 'fld_aaaaaaab', type: 'text' },
            slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title' },
            status: { id: 'fld_aaaaaaad', type: 'enum', options: [{ value: 'idea' }] },
            publishedOn: { id: 'fld_aaaaaaae', type: 'date' },
          },
        }),
      ],
      options,
    );

    expect(problems).toMatchObject([
      {
        path: 'search.fields[2].field',
        code: 'CONFIG_FIELD_NOT_SEARCHABLE',
        message:
          '"status" is a field of type "enum", which cannot be searched as text. ' +
          'Searchable fields of this collection: "title", "slug".',
      },
      { path: 'search.fields[3].field', code: 'CONFIG_FIELD_NOT_SEARCHABLE' },
    ]);
  });

  test('two collections with the same name', () => {
    const second = collection({
      id: 'col_bbbbbbbb',
      fields: { title: { id: 'fld_bbbbbbbb', type: 'text' } },
    });

    expect(found(collection(), second)).toEqual(['name: CONFIG_DUPLICATE_NAME']);
  });

  describe('names in GraphQL (ADR 0119, 0120)', () => {
    const other = (overrides: Partial<CollectionDefinition>): CollectionDefinition =>
      collection({
        id: 'col_bbbbbbbb',
        fields: { title: { id: 'fld_bbbbbbbb', type: 'text' } },
        ...overrides,
      });

    test('a type name of its own is valid', () => {
      expect(found(collection({ graphql: { typeName: 'Note' } }))).toEqual([]);
    });

    test.each(['note', 'Blog_Post', '__Note', '', 'N'.repeat(61)])(
      'the type name %j has not the form of one',
      (typeName) => {
        expect(found(collection({ graphql: { typeName } }))).toEqual([
          'graphql.typeName: CONFIG_INVALID_NAME',
        ]);
      },
    );

    test('graphql takes a type name and nothing else', () => {
      const withMore = { typeName: 'Note', plural: 'Notes' } as { typeName: string };
      const withNone = {} as { typeName: string };

      expect(found(collection({ graphql: withMore }))).toHaveLength(1);
      expect(found(collection({ graphql: withNone }))).toHaveLength(1);
      expect(
        found(collection({ graphql: 'Note' as unknown as { typeName: string } })),
      ).toHaveLength(1);
    });

    test.each(['string', 'boolean'])(
      'a collection named %s would be a scalar of GraphQL',
      (name) => {
        expect(found(collection({ name }))).toEqual(['name: CONFIG_GRAPHQL_NAME_CLASH']);
      },
    );

    test.each(['query', 'mutation', 'subscription'])(
      'a collection named %s is refused, as a reserved name',
      (name) => {
        expect(found(collection({ name }))).toEqual(['name: CONFIG_RESERVED_NAME']);
      },
    );

    test('articleFilter beside article', () => {
      const problems = validateCollections(
        [collection({ name: 'article' }), other({ name: 'articleFilter' })],
        options,
      );

      expect(problems).toEqual([
        {
          collection: 'articleFilter',
          path: 'name',
          code: 'CONFIG_GRAPHQL_NAME_CLASH',
          message:
            'The type of the collection "articleFilter" and the filter of the collection "article" both give the GraphQL type "ArticleFilter". ' +
            'Rename the collection, or give it a type name of its own with "graphql: { typeName }".',
        },
      ]);
    });

    test('a type name that another collection gives', () => {
      expect(
        found(
          collection({ name: 'article' }),
          other({ name: 'saved', graphql: { typeName: 'ArticleFilter' } }),
        ),
      ).toEqual(['graphql.typeName: CONFIG_GRAPHQL_NAME_CLASH']);
      expect(
        found(
          collection({ graphql: { typeName: 'Entry' } }),
          other({ name: 'pages', graphql: { typeName: 'Entry' } }),
        ),
      ).toEqual(['graphql.typeName: CONFIG_GRAPHQL_NAME_CLASH']);
      expect(found(collection({ graphql: { typeName: 'String' } }))).toEqual([
        'graphql.typeName: CONFIG_GRAPHQL_NAME_CLASH',
      ]);
    });

    test('articlesById beside articles: two fields of Query', () => {
      expect(found(collection({ name: 'articles' }), other({ name: 'articlesById' }))).toEqual([
        'name: CONFIG_GRAPHQL_NAME_CLASH',
      ]);
    });

    test('a name that was refused for itself is not compared as well', () => {
      expect(found(collection(), other({}))).toEqual(['name: CONFIG_DUPLICATE_NAME']);
      expect(found(collection({ graphql: { typeName: 'string' } }))).toEqual([
        'graphql.typeName: CONFIG_INVALID_NAME',
      ]);
    });
  });

  test('a default sort or a search field that does not exist', () => {
    const problems = found(
      collection({
        fields: { title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 120 } },
        defaultSort: [
          { field: 'title', direction: 'asc' },
          { field: 'createdOn', direction: 'desc' },
        ],
        search: { fields: [{ field: 'body', weight: 'A' }] },
      }),
    );

    expect(problems).toEqual([
      'defaultSort[1].field: CONFIG_UNKNOWN_FIELD',
      'search.fields[0].field: CONFIG_UNKNOWN_FIELD',
    ]);
  });
});

describe('ids', () => {
  test('the same id on two fields of one collection', () => {
    const problems = validateCollections(
      [
        withFields({
          title: { id: 'fld_aaaaaaab', type: 'text' },
          body: { id: 'fld_aaaaaaab', type: 'text' },
        }),
      ],
      options,
    );

    expect(problems.map((problem) => `${problem.path}: ${problem.code}`)).toEqual([
      'fields.body.id: CONFIG_DUPLICATE_ID',
    ]);
    expect(problems[0]?.message).toContain('the field "title" of the collection "notes"');
  });

  test('the same id in two collections', () => {
    const second = collection({ id: 'col_bbbbbbbb', name: 'tasks' });

    expect(found(collection(), second)).toEqual(['fields.title.id: CONFIG_DUPLICATE_ID']);
  });

  test('a field id with the wrong shape', () => {
    expect(found(withFields({ title: { id: 'fld_title', type: 'text' } }))).toEqual([
      'fields.title.id: CONFIG_INVALID_ID',
    ]);
  });
});

describe('field names', () => {
  test.each(RESERVED_FIELD_NAMES)('"%s" is reserved', (name) => {
    expect(found(withFields({ [name]: { id: 'fld_aaaaaaab', type: 'text' } }))).toEqual([
      `fields.${name}: CONFIG_RESERVED_NAME`,
    ]);
  });

  test('every property that all JavaScript objects have is refused as a field name', () => {
    // Either the name is reserved, or the shape of names already rules it out.
    for (const name of Object.getOwnPropertyNames(Object.prototype)) {
      expect(isValidName(name) && !RESERVED_FIELD_NAMES.includes(name), name).toBe(false);
    }
    expect(RESERVED_FIELD_NAMES).toContain('prototype');
  });

  test.each(['userId', 'htmlUrl', 'planB', 'address2', 'h2o', 'x'])(
    'the name "%s" is allowed',
    (name) => {
      expect(found(withFields({ [name]: { id: 'fld_aaaaaaab', type: 'text' } }))).toEqual([]);
    },
  );

  test.each(['_internal', 'first__name', 'first_name', 'Title', '1st', 'userID', 'htmlURL'])(
    'the name "%s" is not allowed',
    (name) => {
      expect(found(withFields({ [name]: { id: 'fld_aaaaaaab', type: 'text' } }))).toEqual([
        `fields.${name}: CONFIG_INVALID_NAME`,
      ]);
    },
  );
});

describe('the length of a field name', () => {
  test('a name whose column would have a name over 63 bytes is refused', () => {
    const field = { id: 'fld_aaaaaaab', type: 'text' } as const;
    expect(found(withFields({ ['a'.repeat(63)]: field }))).toEqual([]);
    expect(found(withFields({ ['a'.repeat(64)]: field }))).toEqual([
      `fields.${'a'.repeat(64)}: CONFIG_NAME_TOO_LONG`,
    ]);
    const camel = `a${'Bc'.repeat(21)}`;
    expect(found(withFields({ [camel]: field }))).toEqual([
      `fields.${camel}: CONFIG_NAME_TOO_LONG`,
    ]);
  });
});

describe('options every field type shares', () => {
  test('a field type that does not exist', () => {
    const problems = validateCollections(
      [withFields({ variants: untyped({ id: 'fld_aaaaaaab', type: 'combinations' }) })],
      options,
    );

    expect(problems).toMatchObject([
      {
        path: 'fields.variants.type',
        code: 'CONFIG_UNKNOWN_FIELD_TYPE',
        message:
          '"combinations" is not a field type. Field types: "text", "slug", "enum", "date", "datetime", "integer", "decimal", "boolean", "money", "json".',
      },
    ]);
  });

  test('a label or description in a locale that is not configured', () => {
    const problems = found(
      withFields({
        title: {
          id: 'fld_aaaaaaab',
          type: 'text',
          label: { en: 'Title', de: 'Titel' },
          description: { fr: 'Le titre' },
        },
      }),
    );

    expect(problems).toEqual([
      'fields.title.label.de: CONFIG_UNKNOWN_LOCALE',
      'fields.title.description.fr: CONFIG_UNKNOWN_LOCALE',
    ]);
  });

  test('unique per locale on a field that is not localized', () => {
    const field: FieldDefinition = {
      id: 'fld_aaaaaaab',
      type: 'text',
      unique: { scope: ['locale'] },
    };

    expect(found(withFields({ title: field }))).toEqual([
      'fields.title.unique.scope: CONFIG_UNIQUE_SCOPE_NOT_LOCALIZED',
    ]);
    expect(found(withFields({ title: { ...field, localized: true } }))).toEqual([]);
    expect(found(withFields({ title: { ...field, unique: true } }))).toEqual([]);
  });

  test('a unique scope listed twice', () => {
    expect(
      found(
        withFields({
          title: {
            id: 'fld_aaaaaaab',
            type: 'text',
            localized: true,
            unique: { scope: ['locale', 'locale'] },
          },
        }),
      ),
    ).toEqual(['fields.title.unique.scope[1]: CONFIG_DUPLICATE_UNIQUE_SCOPE']);
  });

  test('a live field that is localized', () => {
    expect(
      found(
        withFields({ views: { id: 'fld_aaaaaaab', type: 'text', live: true, localized: true } }),
      ),
    ).toEqual(['fields.views.live: CONFIG_LIVE_FIELD_NOT_ALLOWED']);
    expect(found(withFields({ views: { id: 'fld_aaaaaaab', type: 'text', live: true } }))).toEqual(
      [],
    );
  });

  test('both a literal default and a generated one', () => {
    expect(
      found(
        withFields({
          token: { id: 'fld_aaaaaaab', type: 'text', default: 'x', defaultFrom: 'uuid' },
        }),
      ),
    ).toEqual(['fields.token.defaultFrom: CONFIG_DEFAULT_CONFLICT']);
  });
});

describe('text fields', () => {
  test.each([
    [{ minLength: -1 }, 'fields.title.minLength: CONFIG_INVALID_LIMIT'],
    [{ maxLength: 1.5 }, 'fields.title.maxLength: CONFIG_INVALID_LIMIT'],
    [{ minLength: 10, maxLength: 5 }, 'fields.title.minLength: CONFIG_MIN_ABOVE_MAX'],
    [{ pattern: '[a-z', maxLength: 20 }, 'fields.title.pattern: CONFIG_INVALID_PATTERN'],
    [{ pattern: '^[a-z]+$' }, 'fields.title.pattern: CONFIG_PATTERN_WITHOUT_MAX_LENGTH'],
    [
      { pattern: '^[a-z]+$', maxLength: 1001 },
      'fields.title.maxLength: CONFIG_PATTERN_WITHOUT_MAX_LENGTH',
    ],
    [{ default: 'abc', minLength: 5 }, 'fields.title.default: CONFIG_INVALID_DEFAULT'],
    [{ default: 'abcdef', maxLength: 5 }, 'fields.title.default: CONFIG_INVALID_DEFAULT'],
    [
      { default: 'abc', pattern: '^[0-9]+$', maxLength: 20 },
      'fields.title.default: CONFIG_INVALID_DEFAULT',
    ],
  ])('%j', (fieldOptions, expected) => {
    expect(
      found(withFields({ title: { id: 'fld_aaaaaaab', type: 'text', ...fieldOptions } })),
    ).toEqual([expected]);
  });

  test('a default that fits its limits', () => {
    expect(
      found(
        withFields({
          code: {
            id: 'fld_aaaaaaab',
            type: 'text',
            default: 'AB-12',
            minLength: 5,
            maxLength: 5,
            pattern: '^[A-Z0-9-]+$',
          },
        }),
      ),
    ).toEqual([]);
  });

  test.each([
    ['an emoji', '🙂'],
    ['a letter outside the Basic Multilingual Plane', '𝒳'],
    ['a Croatian letter', 'č'],
  ])('%s is one character, although it can be two UTF-16 units', (_description, text) => {
    const field = (maxLength: number): FieldDefinition => ({
      id: 'fld_aaaaaaab',
      type: 'text',
      default: `${text}${text}`,
      maxLength,
    });

    expect(found(withFields({ mood: field(2) }))).toEqual([]);
    expect(found(withFields({ mood: field(1) }))).toEqual([
      'fields.mood.default: CONFIG_INVALID_DEFAULT',
    ]);
  });

  test('length is counted in code points, so one visible character can count as several', () => {
    const flag = '🇭🇷';
    const field = (maxLength: number): FieldDefinition => ({
      id: 'fld_aaaaaaab',
      type: 'text',
      default: flag,
      maxLength,
    });

    expect(flag.length).toBe(4);
    expect(found(withFields({ country: field(2) }))).toEqual([]);
    expect(found(withFields({ country: field(1) }))).toEqual([
      'fields.country.default: CONFIG_INVALID_DEFAULT',
    ]);
  });
});

describe('nothing public is derived from a private field', () => {
  const secret: FieldDefinition = {
    id: 'fld_aaaaaaab',
    type: 'text',
    required: 'always',
    private: true,
  };

  test('a slug that is not private cannot be generated from a private field', () => {
    expect(
      found(
        withFields({
          secret,
          slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'secret' },
        }),
      ),
    ).toEqual(['fields.slug.from: CONFIG_PRIVATE_SLUG_SOURCE']);
  });

  test('a private slug may have a private source', () => {
    expect(
      found(
        withFields({
          secret,
          slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'secret', private: true },
        }),
      ),
    ).toEqual([]);
  });

  test('the default sort cannot name a private field', () => {
    expect(
      found(
        collection({
          fields: {
            secret: { ...secret, maxLength: 200 },
            title: { id: 'fld_aaaaaaac', type: 'text', maxLength: 200 },
          },
          defaultSort: [
            { field: 'title', direction: 'asc' },
            { field: 'secret', direction: 'desc' },
          ],
        }),
      ),
    ).toEqual(['defaultSort[1].field: CONFIG_PRIVATE_DEFAULT_SORT']);
  });

  test('the title field cannot be private', () => {
    expect(found(collection({ fields: { secret }, titleField: 'secret' }))).toEqual([
      'titleField: CONFIG_PRIVATE_TITLE_FIELD',
    ]);
  });

  test('a collection that never reaches "published" may sort by a private field and use one as its title', () => {
    expect(
      found(
        collection({
          drafts: false,
          fields: { secret: { ...secret, maxLength: 200 } },
          titleField: 'secret',
          defaultSort: [{ field: 'secret', direction: 'asc' }],
        }),
      ),
    ).toEqual([]);
  });

  test('a collection without drafts that is delivered reaches "published": the same two are refused (ADR 0186)', () => {
    const delivered = (more: Partial<CollectionDefinition>): CollectionDefinition =>
      collection({
        drafts: false,
        delivery: true,
        fields: {
          secret: { ...secret, maxLength: 200 },
          title: { id: 'fld_aaaaaaac', type: 'text', required: 'always', maxLength: 200 },
        },
        ...more,
      });

    expect(found(delivered({ titleField: 'secret' }))).toEqual([
      'titleField: CONFIG_PRIVATE_TITLE_FIELD',
    ]);
    expect(found(delivered({ defaultSort: [{ field: 'secret', direction: 'asc' }] }))).toEqual([
      'defaultSort[0].field: CONFIG_PRIVATE_DEFAULT_SORT',
    ]);
    // With a public title and a public order it is a valid definition.
    expect(
      found(
        delivered({ titleField: 'title', defaultSort: [{ field: 'title', direction: 'asc' }] }),
      ),
    ).toEqual([]);
    // "delivery: false" is the same as no "delivery": the collection is not public.
    expect(
      found(
        delivered({
          delivery: false,
          titleField: 'secret',
          defaultSort: [{ field: 'secret', direction: 'asc' }],
        }),
      ),
    ).toEqual([]);
  });

  test.each(['and', 'or', 'not'])('"%s" is a word of a filter and not a field name', (name) => {
    expect(found(withFields({ [name]: { id: 'fld_aaaaaaab', type: 'text' } }))).toEqual([
      `fields.${name}: CONFIG_RESERVED_NAME`,
    ]);
  });
});

describe('"delivery" is an option of a collection without drafts (ADR 0186)', () => {
  /** As it could arrive from code that did not pass the compiler: the type has no "delivery" beside drafts. */
  const withDrafts = (delivery: unknown): CollectionDefinition =>
    ({ ...collection({ drafts: true }), delivery }) as unknown as CollectionDefinition;

  test.each([true, false])('beside "drafts: true" it is refused, also as %s', (delivery) => {
    expect(found(withDrafts(delivery))).toEqual(['delivery: CONFIG_DELIVERY_WITH_DRAFTS']);
  });

  test('the problem says what to do, and a collection with drafts that does not say it has none', () => {
    const [problem] = validateCollections([withDrafts(false)], options);
    expect(problem?.message).toBe(
      '"delivery" is an option of a collection without drafts. This one has drafts, and the delivery API serves what was published of it. Remove "delivery".',
    );
    expect(found(collection({ drafts: true }))).toEqual([]);
  });

  test.each([true, false])('beside "drafts: false" it is valid, as %s', (delivery) => {
    expect(found(collection({ drafts: false, delivery }))).toEqual([]);
  });

  test.each(['yes', 1, null, {}])(
    'a value that is no true or false is refused by the shape: %j',
    (delivery) => {
      const definition = {
        ...collection({ drafts: false }),
        delivery,
      } as unknown as CollectionDefinition;
      expect(found(definition)).toEqual(['delivery: CONFIG_INVALID_OPTION_VALUE']);
    },
  );
});

describe('the default sort names only what a list can be sorted by', () => {
  const sortedBy = (field: FieldDefinition) =>
    found(
      collection({
        fields: { title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 200 }, sorted: field },
        defaultSort: [
          { field: 'title', direction: 'asc' },
          { field: 'sorted', direction: 'desc' },
        ],
      }),
    );

  test('a text without a maxLength, or with one above 200, is refused', () => {
    for (const field of [
      { id: 'fld_aaaaaaac', type: 'text' },
      { id: 'fld_aaaaaaac', type: 'text', maxLength: 201 },
      { id: 'fld_aaaaaaac', type: 'text', maxLength: 5000 },
    ] as const) {
      expect(sortedBy(field)).toEqual(['defaultSort[1].field: CONFIG_DEFAULT_SORT_NOT_SORTABLE']);
    }
  });

  test('an enum with a value longer than 200 characters is refused as an enum, not as a sort', () => {
    expect(
      sortedBy({
        id: 'fld_aaaaaaac',
        type: 'enum',
        options: [{ value: 'a' }, { value: 'b'.repeat(201) }],
      }),
    ).toEqual(['fields.sorted.options[1].value: CONFIG_INVALID_LIMIT']);
  });

  test('a text of at most 200, a slug, an enum and a date are accepted', () => {
    for (const field of [
      { id: 'fld_aaaaaaac', type: 'text', maxLength: 200 },
      { id: 'fld_aaaaaaac', type: 'text', maxLength: 1 },
      { id: 'fld_aaaaaaac', type: 'slug', from: 'title' },
      { id: 'fld_aaaaaaac', type: 'enum', options: [{ value: 'a'.repeat(200) }] },
      { id: 'fld_aaaaaaac', type: 'date' },
    ] as const) {
      expect(sortedBy(field)).toEqual([]);
    }
  });
});

describe('slug fields', () => {
  const slugWith = (maxLength: number) =>
    withFields({
      title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 300 },
      slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title', maxLength },
    });

  test.each([1, 60, 200])('a limit of %i is accepted', (maxLength) => {
    expect(found(slugWith(maxLength))).toEqual([]);
  });

  test.each([0, -1, 1.5, 201, 100_000])(
    'a limit of %d is refused: a slug has at most 200 characters, and a definition may only lower that',
    (maxLength) => {
      expect(found(slugWith(maxLength))).toEqual(['fields.slug.maxLength: CONFIG_INVALID_LIMIT']);
    },
  );

  const title: FieldDefinition = { id: 'fld_aaaaaaab', type: 'text' };

  test('generated from a field that does not exist', () => {
    const problems = validateCollections(
      [withFields({ title, slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'titel' } })],
      options,
    );

    expect(problems).toMatchObject([
      {
        path: 'fields.slug.from',
        code: 'CONFIG_UNKNOWN_FIELD',
        message: 'There is no field named "titel". Text fields of this collection: "title".',
      },
    ]);
  });

  test('generated from a field that is not text', () => {
    expect(
      found(
        withFields({
          publishedOn: { id: 'fld_aaaaaaab', type: 'date' },
          slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'publishedOn' },
        }),
      ),
    ).toEqual(['fields.slug.from: CONFIG_SLUG_SOURCE_NOT_TEXT']);
  });

  test('generated from itself', () => {
    expect(found(withFields({ slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'slug' } }))).toEqual(
      ['fields.slug.from: CONFIG_SLUG_SOURCE_NOT_TEXT'],
    );
  });

  test('a localized slug generated from a field that is not localized', () => {
    const slug: FieldDefinition = {
      id: 'fld_aaaaaaac',
      type: 'slug',
      from: 'title',
      localized: true,
    };

    expect(found(withFields({ title, slug }))).toEqual([
      'fields.slug.from: CONFIG_SLUG_SOURCE_NOT_LOCALIZED',
    ]);
    expect(found(withFields({ title: { ...title, localized: true }, slug }))).toEqual([]);
  });

  test('a slug that is not localized may come from a localized field', () => {
    expect(
      found(
        withFields({
          title: { ...title, localized: true },
          slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'title' },
        }),
      ),
    ).toEqual([]);
  });

  test('a field name that is also a property of every object is still unknown', () => {
    expect(
      found(withFields({ title, slug: { id: 'fld_aaaaaaac', type: 'slug', from: 'toString' } })),
    ).toEqual(['fields.slug.from: CONFIG_UNKNOWN_FIELD']);
  });
});

describe('enum fields', () => {
  test('without options', () => {
    expect(
      found(withFields({ status: { id: 'fld_aaaaaaab', type: 'enum', options: [] } })),
    ).toEqual(['fields.status.options: CONFIG_ENUM_WITHOUT_OPTIONS']);
  });

  test('a value is at most 200 characters long, counted as characters', () => {
    const astral = String.fromCodePoint(0x1f600);
    const withValue = (value: string) =>
      withFields({
        status: { id: 'fld_aaaaaaab', type: 'enum', options: [{ value: 'idea' }, { value }] },
      });
    expect(found(withValue('a'.repeat(200)))).toEqual([]);
    // 200 characters that are 400 UTF-16 units.
    expect(found(withValue(astral.repeat(200)))).toEqual([]);
    expect(found(withValue('a'.repeat(201)))).toEqual([
      'fields.status.options[1].value: CONFIG_INVALID_LIMIT',
    ]);
    expect(found(withValue(astral.repeat(201)))).toEqual([
      'fields.status.options[1].value: CONFIG_INVALID_LIMIT',
    ]);
  });

  test('the message about a value that is too long does not repeat it', () => {
    const problems = validateCollections(
      [
        withFields({
          status: { id: 'fld_aaaaaaab', type: 'enum', options: [{ value: 'x'.repeat(5000) }] },
        }),
      ],
      { locales: ['hr', 'en'] },
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]?.message.length).toBeLessThan(200);
  });

  test('the same value twice', () => {
    expect(
      found(
        withFields({
          status: {
            id: 'fld_aaaaaaab',
            type: 'enum',
            options: [{ value: 'idea' }, { value: 'ready' }, { value: 'idea' }],
          },
        }),
      ),
    ).toEqual(['fields.status.options[2].value: CONFIG_DUPLICATE_ENUM_VALUE']);
  });

  test('a default that is not one of the options', () => {
    const problems = validateCollections(
      [
        withFields({
          status: {
            id: 'fld_aaaaaaab',
            type: 'enum',
            options: [{ value: 'idea' }, { value: 'ready' }],
            default: 'idae',
          },
        }),
      ],
      options,
    );

    expect(problems).toMatchObject([
      {
        path: 'fields.status.default',
        code: 'CONFIG_INVALID_DEFAULT',
        message: '"idae" is not one of the options: "idea", "ready".',
      },
    ]);
  });

  test('an option label in a locale that is not configured', () => {
    expect(
      found(
        withFields({
          status: {
            id: 'fld_aaaaaaab',
            type: 'enum',
            options: [{ value: 'idea', label: { en: 'Idea', it: 'Idea' } }],
          },
        }),
      ),
    ).toEqual(['fields.status.options[0].label.it: CONFIG_UNKNOWN_LOCALE']);
  });
});

describe('enum fields with "multiple" (ADR 0181)', () => {
  const OPTIONS = [{ value: 'a' }, { value: 'b' }, { value: 'c' }];
  const list = (more: Record<string, unknown> = {}): FieldDefinition =>
    untyped({ id: 'fld_aaaaaaac', type: 'enum', multiple: true, options: OPTIONS, ...more });
  const withList = (more: Record<string, unknown> = {}, rest: Partial<CollectionDefinition> = {}) =>
    collection({
      fields: { title: { id: 'fld_aaaaaaab', type: 'text' }, tags: list(more) },
      ...rest,
    });

  test('is valid, also required, localized, private, with an index of its own and with a default that is a list', () => {
    expect(found(withList())).toEqual([]);
    expect(found(withList({ required: true, localized: true }))).toEqual([]);
    expect(found(withList({ private: true, default: ['b', 'a'] }))).toEqual([]);
    expect(found(withList({ index: true }))).toEqual([]);
    expect(found(withList({ multiple: false, default: 'a', unique: true }))).toEqual([]);
  });

  test('"multiple" is true or false', () => {
    expect(found(withList({ multiple: 'yes' }))).toEqual([
      'fields.tags.multiple: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test('at most 1000 options', () => {
    const options = (count: number) =>
      Array.from({ length: count }, (_, index) => ({ value: `v${String(index)}` }));
    expect(found(withList({ options: options(1000) }))).toEqual([]);
    expect(found(withList({ options: options(1001) }))).toEqual([
      'fields.tags.options: CONFIG_INVALID_LIMIT',
    ]);
    // An enum of one value has no such limit.
    expect(found(withList({ multiple: false, options: options(1001) }))).toEqual([]);
  });

  test('takes no "unique"', () => {
    expect(found(withList({ unique: true }))).toEqual([
      'fields.tags.unique: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
    ]);
  });

  test('a default is a list of options, not empty, none twice: the rules of a write', () => {
    expect(found(withList({ default: 'a' }))).toEqual([
      'fields.tags.default: CONFIG_INVALID_DEFAULT',
    ]);
    expect(found(withList({ default: [] }))).toEqual([
      'fields.tags.default: CONFIG_INVALID_DEFAULT',
    ]);
    expect(found(withList({ default: ['a', 'x'] }))).toEqual([
      'fields.tags.default[1]: CONFIG_INVALID_DEFAULT',
    ]);
    expect(found(withList({ default: ['a', 'b', 'a'] }))).toEqual([
      'fields.tags.default[2]: CONFIG_INVALID_DEFAULT',
    ]);
    // And a list is no default of an enum of one value.
    expect(found(withList({ multiple: false, default: ['a'] }))).toEqual([
      'fields.tags.default: CONFIG_INVALID_DEFAULT',
    ]);
  });

  const said = (given: CollectionDefinition): unknown[] =>
    validateCollections([given], options).map((problem) => [problem.path, problem.code]);
  const always = { required: 'always' };

  test('is no title, orders no list, and no slug is made from it', () => {
    expect(said(withList(always, { titleField: 'tags' }))).toEqual([
      ['titleField', 'CONFIG_TITLE_FIELD_TYPE'],
    ]);
    expect(said(withList({}, { defaultSort: [{ field: 'tags', direction: 'asc' }] }))).toEqual([
      ['defaultSort[0].field', 'CONFIG_DEFAULT_SORT_NOT_SORTABLE'],
    ]);
    expect(
      said(
        collection({
          fields: {
            title: { id: 'fld_aaaaaaab', type: 'text' },
            tags: list(),
            slug: { id: 'fld_aaaaaaad', type: 'slug', from: 'tags' },
          },
        }),
      ),
    ).toEqual([['fields.slug.from', 'CONFIG_SLUG_SOURCE_NOT_TEXT']]);
    // The same field with one value is a title and orders a list.
    expect(
      said(
        withList(
          { ...always, multiple: false },
          { titleField: 'tags', defaultSort: [{ field: 'tags', direction: 'asc' }] },
        ),
      ),
    ).toEqual([]);
  });

  test('is in no "unique" and no index over several fields, and the message does not say what is untrue of the type', () => {
    const inUnique = validateCollections(
      [withList({}, { unique: [{ fields: ['title', 'tags'] }] })],
      options,
    );
    expect(inUnique.map((problem) => [problem.path, problem.code])).toEqual([
      ['unique[0].fields[1]', 'CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    ]);
    expect(inUnique[0]?.message).toBe(
      '"tags", a field of type "enum" as it is written, takes no part in a "unique" of a collection: its values are not compared whole.',
    );
    const inIndex = validateCollections(
      [withList({}, { indexes: [{ fields: ['title', 'tags'] }] })],
      options,
    );
    expect(inIndex.map((problem) => [problem.path, problem.code])).toEqual([
      ['indexes[0].fields[1]', 'CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    ]);
    expect(inIndex[0]?.message).toBe(
      '"tags", a field of type "enum" as it is written, takes no part in an index of a collection: no order goes by its values.',
    );
    // The same field with one value is in both.
    expect(
      said(
        withList(
          { multiple: false },
          { unique: [{ fields: ['title', 'tags'] }], indexes: [{ fields: ['tags', 'title'] }] },
        ),
      ),
    ).toEqual([]);
  });
});

describe('date fields', () => {
  test.each([
    [{ min: '2026-02-30' }, 'fields.day.min: CONFIG_INVALID_LIMIT'],
    [{ max: '12/10/2026' }, 'fields.day.max: CONFIG_INVALID_LIMIT'],
    [{ min: '2026-12-31', max: '2026-01-01' }, 'fields.day.min: CONFIG_MIN_ABOVE_MAX'],
    [{ default: 'today' }, 'fields.day.default: CONFIG_INVALID_DEFAULT'],
    [{ default: '2025-12-31', min: '2026-01-01' }, 'fields.day.default: CONFIG_INVALID_DEFAULT'],
    [{ default: '2027-01-01', max: '2026-12-31' }, 'fields.day.default: CONFIG_INVALID_DEFAULT'],
  ])('%j', (fieldOptions, expected) => {
    expect(
      found(withFields({ day: { id: 'fld_aaaaaaab', type: 'date', ...fieldOptions } })),
    ).toEqual([expected]);
  });

  test('a leap day is a date', () => {
    expect(
      found(withFields({ day: { id: 'fld_aaaaaaab', type: 'date', default: '2028-02-29' } })),
    ).toEqual([]);
  });
});

describe('datetime fields (ADR 0152)', () => {
  const datetime = (more: Record<string, unknown>): CollectionDefinition =>
    withFields({ at: untyped({ id: 'fld_aaaaaaab', type: 'datetime', ...more }) });

  test('limits in the one form of an instant, a default from the clock, an index and unique are valid', () => {
    expect(
      found(
        datetime({
          min: '2000-01-01T00:00:00.000Z',
          max: '2099-12-31T23:59:59.999Z',
          defaultFrom: 'now',
          index: true,
          unique: true,
        }),
        // The same instant at both ends: a field that holds one moment.
        collection({
          id: 'col_aaaaaaac',
          name: 'moments',
          fields: {
            at: {
              id: 'fld_aaaaaaad',
              type: 'datetime',
              min: '2026-12-14T21:30:00.000Z',
              max: '2026-12-14T21:30:00.000Z',
            },
          },
        }),
      ),
    ).toEqual([]);
  });

  test.each([
    ['an offset', '2026-12-14T22:30:00.000+01:00'],
    ['no decimals', '2026-12-14T21:30:00Z'],
    ['more decimals', '2026-12-14T21:30:00.000000Z'],
    ['a date alone', '2026-12-14'],
    ['a day that does not exist', '2026-02-30T12:00:00.000Z'],
    ['the hour 24', '2026-12-14T24:00:00.000Z'],
    ['the year 0000', '0000-01-01T00:00:00.000Z'],
    ['a space for the T', '2026-12-14 21:30:00.000Z'],
    ['the empty text', ''],
  ])('a limit with %s is no instant', (_name, limit) => {
    expect(found(datetime({ min: limit }))).toEqual(['fields.at.min: CONFIG_INVALID_LIMIT']);
    expect(found(datetime({ max: limit }))).toEqual(['fields.at.max: CONFIG_INVALID_LIMIT']);
  });

  test('min after max, by a millisecond', () => {
    expect(
      found(datetime({ min: '2026-12-14T21:30:00.001Z', max: '2026-12-14T21:30:00.000Z' })),
    ).toEqual(['fields.at.min: CONFIG_MIN_ABOVE_MAX']);
  });

  test('the first and the last moment an instant can be are limits', () => {
    expect(
      found(datetime({ min: '0001-01-01T00:00:00.000Z', max: '9999-12-31T23:59:59.999Z' })),
    ).toEqual([]);
  });

  // Reserved for an instant kept with the zone it was typed in; it comes by its own ADR.
  test.each([
    ['zone', 'stored'],
    ['default', '2026-12-14T21:30:00.000Z'],
    ['defaultFrom', 'uuid'],
    ['maxLength', 10],
    ['options', []],
  ])('the option "%s" is not one a datetime has', (option, value) => {
    const problems = validateCollections([datetime({ [option]: value })], options);

    expect(problems.length).toBeGreaterThan(0);
    expect(problems.every((problem) => problem.path.startsWith('fields.at'))).toBe(true);
  });

  test('a limit that is no text is refused by the shape, and no rule runs on it', () => {
    expect(found(datetime({ min: 20_261_214 })).every((one) => one.startsWith('fields.at'))).toBe(
      true,
    );
    expect(found(datetime({ min: 20_261_214 }))).not.toEqual([]);
  });
});

describe('integer fields (ADR 0148)', () => {
  const integer = (fieldOptions: Record<string, unknown>) =>
    withFields({ count: untyped({ id: 'fld_aaaaaaab', type: 'integer', ...fieldOptions }) });

  test.each([
    {},
    { min: 0 },
    { max: 0 },
    { min: -2_147_483_648, max: 2_147_483_647 },
    { min: 5, max: 5, default: 5 },
    { default: 0 },
    { index: true },
    { unique: true },
    { required: 'always', default: -1 },
  ])('%j is accepted', (fieldOptions) => {
    expect(found(integer(fieldOptions))).toEqual([]);
  });

  test.each([
    [{ min: 2_147_483_648 }, 'fields.count.min: CONFIG_INVALID_LIMIT'],
    [{ max: -2_147_483_649 }, 'fields.count.max: CONFIG_INVALID_LIMIT'],
    [{ max: 9_007_199_254_740_992 }, 'fields.count.max: CONFIG_INVALID_LIMIT'],
    [{ min: 10, max: 1 }, 'fields.count.min: CONFIG_MIN_ABOVE_MAX'],
    [{ default: 2_147_483_648 }, 'fields.count.default: CONFIG_INVALID_DEFAULT'],
    [{ default: 0, min: 1 }, 'fields.count.default: CONFIG_INVALID_DEFAULT'],
    [{ default: 11, max: 10 }, 'fields.count.default: CONFIG_INVALID_DEFAULT'],
  ])('%j', (fieldOptions, expected) => {
    expect(found(integer(fieldOptions))).toEqual([expected]);
  });

  test.each([
    { min: 1.5 },
    { max: '10' },
    { default: '5' },
    { default: 5.5 },
    { default: true },
    { maxLength: 5 },
    { options: [{ value: 'a' }] },
    { defaultFrom: 'now' },
  ])('%j is not the shape of an integer field: nothing is converted', (fieldOptions) => {
    expect(found(integer(fieldOptions))).not.toEqual([]);
  });

  test('a list can be sorted by it, and it is no field of a search', () => {
    const sorted = collection({
      fields: { count: { id: 'fld_aaaaaaab', type: 'integer' } },
      defaultSort: [{ field: 'count', direction: 'desc' }],
    });
    expect(found(sorted)).toEqual([]);
  });
});

describe('decimal fields (ADR 0150)', () => {
  const decimal = (fieldOptions: Record<string, unknown>) =>
    withFields({
      weight: untyped({
        id: 'fld_aaaaaaab',
        type: 'decimal',
        precision: 6,
        scale: 2,
        ...fieldOptions,
      }),
    });

  test.each([
    {},
    { precision: 1, scale: 0 },
    { precision: 38, scale: 38 },
    { precision: 38, scale: 0 },
    { min: '0' },
    { min: '-1.5', max: '9999.99' },
    { min: '0.5', max: '0.50', default: '0.5' },
    { default: '-0' },
    { index: true },
    { unique: true },
    { required: 'always', default: '0.00' },
  ])('%j is accepted', (fieldOptions) => {
    expect(found(decimal(fieldOptions))).toEqual([]);
  });

  test.each([
    [{ precision: 0 }, ['fields.weight.precision: CONFIG_INVALID_LIMIT']],
    [{ precision: 39 }, ['fields.weight.precision: CONFIG_INVALID_LIMIT']],
    [{ scale: -1 }, ['fields.weight.scale: CONFIG_INVALID_LIMIT']],
    [{ scale: 7 }, ['fields.weight.scale: CONFIG_INVALID_LIMIT']],
    [{ min: '2,5' }, ['fields.weight.min: CONFIG_INVALID_LIMIT']],
    [{ max: '1e3' }, ['fields.weight.max: CONFIG_INVALID_LIMIT']],
    // As a value is: what is written is judged, so three decimals are no limit of a field with two.
    [{ min: '0.500' }, ['fields.weight.min: CONFIG_INVALID_LIMIT']],
    [{ max: '10000' }, ['fields.weight.max: CONFIG_INVALID_LIMIT']],
    [{ min: '10', max: '9.99' }, ['fields.weight.min: CONFIG_MIN_ABOVE_MAX']],
    [{ default: '2.555' }, ['fields.weight.default: CONFIG_INVALID_DEFAULT']],
    [{ default: 'two' }, ['fields.weight.default: CONFIG_INVALID_DEFAULT']],
    [{ default: '0', min: '0.01' }, ['fields.weight.default: CONFIG_INVALID_DEFAULT']],
    [{ default: '10', max: '9.99' }, ['fields.weight.default: CONFIG_INVALID_DEFAULT']],
  ])('%j', (fieldOptions, expected) => {
    expect(found(decimal(fieldOptions))).toEqual(expected);
  });

  test('the limits are compared as numbers: as texts "9.99" would be above "10"', () => {
    expect(found(decimal({ min: '9.99', max: '10' }))).toEqual([]);
    expect(found(decimal({ min: '9.99', max: '10', default: '9.995' }))).toEqual([
      'fields.weight.default: CONFIG_INVALID_DEFAULT',
    ]);
  });

  test('a limit of a column that cannot exist is not judged: one problem, of the column', () => {
    expect(found(decimal({ precision: 99, min: 'x', default: 'y' }))).toEqual([
      'fields.weight.precision: CONFIG_INVALID_LIMIT',
    ]);
  });

  test.each([
    { precision: undefined },
    { scale: undefined },
    { precision: '6' },
    { scale: 2.5 },
    { min: 0.5 },
    { max: 10 },
    { default: 2.5 },
    { default: true },
    { maxLength: 5 },
    { defaultFrom: 'now' },
  ])(
    '%j is not the shape of a decimal field: nothing is converted, and both digits are required',
    (fieldOptions) => {
      expect(found(decimal(fieldOptions))).not.toEqual([]);
    },
  );

  test('a list can be sorted by it, and it is no field of a search', () => {
    const sorted = collection({
      fields: { weight: { id: 'fld_aaaaaaab', type: 'decimal', precision: 6, scale: 2 } },
      defaultSort: [{ field: 'weight', direction: 'desc' }],
    });
    expect(found(sorted)).toEqual([]);
  });
});

describe('boolean fields (ADR 0147)', () => {
  const boolean = (fieldOptions: Record<string, unknown>) =>
    withFields({ done: untyped({ id: 'fld_aaaaaaab', type: 'boolean', ...fieldOptions }) });

  test.each([
    {},
    { default: true },
    { default: false },
    { required: 'always', default: false },
    { required: true },
    { localized: true },
    { private: true },
    // Asks for nothing.
    { index: false },
  ])('%j is accepted', (fieldOptions) => {
    expect(found(boolean(fieldOptions))).toEqual([]);
  });

  test.each([
    [{ index: true }, 'fields.done.index: CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    [{ unique: true }, 'fields.done.unique: CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
  ])(
    '%j is refused: an index on two values, a collection of two documents',
    (fieldOptions, expected) => {
      expect(found(boolean(fieldOptions))).toEqual([expected]);
    },
  );

  test.each([
    { default: 'true' },
    { default: 1 },
    { default: 0 },
    { default: null },
    { defaultFrom: 'now' },
    { min: 0 },
    { options: [{ value: 'yes' }] },
  ])('%j is not the shape of a boolean field: nothing is converted', (fieldOptions) => {
    expect(found(boolean(fieldOptions))).not.toEqual([]);
  });

  test('a list can be sorted by it', () => {
    const sorted = collection({
      fields: { done: { id: 'fld_aaaaaaab', type: 'boolean' } },
      defaultSort: [{ field: 'done', direction: 'desc' }],
    });
    expect(found(sorted)).toEqual([]);
  });
});

describe('derived names', () => {
  test.each([
    ['title', 'title'],
    ['publishedOn', 'published_on'],
    ['htmlUrl', 'html_url'],
    ['planB', 'plan_b'],
    ['address2Line', 'address2_line'],
  ])('"%s" becomes "%s"', (name, expected) => {
    expect(toSnakeCase(name)).toBe(expected);
  });

  test('two valid names never share a derived name', () => {
    // Every name of up to five characters from a small alphabet.
    const alphabet = ['a', 'b', 'A', 'B', '1'];
    let names = [''];
    const valid: string[] = [];
    for (let length = 1; length <= 5; length += 1) {
      names = names.flatMap((prefix) => alphabet.map((character) => prefix + character));
      valid.push(...names.filter((name) => isValidName(name)));
    }

    const derived = new Set(valid.map((name) => toSnakeCase(name)));

    expect(valid.length).toBeGreaterThan(100);
    expect(derived.size).toBe(valid.length);
  });

  test('two uppercase letters in a row are refused', () => {
    expect(isValidName('userId')).toBe(true);
    expect(isValidName('userID')).toBe(false);
  });
});

// `unique` and `indexes` of a collection (plan repository, ADR 0157).
describe('constraints and indexes over several fields', () => {
  const FIELDS: FieldDefinitions = {
    title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 100 },
    sku: { id: 'fld_aaaaaaac', type: 'slug', from: 'title' },
    supplier: { id: 'fld_aaaaaaad', type: 'enum', options: [{ value: 'a' }, { value: 'b' }] },
    day: { id: 'fld_aaaaaaae', type: 'date' },
    rank: { id: 'fld_aaaaaaaf', type: 'integer' },
    done: { id: 'fld_aaaaaaag', type: 'boolean' },
    teaser: { id: 'fld_aaaaaaah', type: 'text', localized: true },
    cost: { id: 'fld_aaaaaaaj', type: 'integer', private: true },
  };
  const withOptions = (
    options: Pick<CollectionDefinition, 'unique' | 'indexes'>,
    drafts = true,
  ): CollectionDefinition => collection({ fields: FIELDS, drafts, ...options });

  test.each([
    [{ unique: [{ fields: ['sku', 'supplier'] }] }],
    [{ unique: [{ fields: ['title', 'day', 'rank', 'supplier', 'sku'] }] }],
    [{ indexes: [{ fields: ['supplier', 'day'] }] }],
    // A private field may be in an index: it is built in "content" only.
    [{ indexes: [{ fields: ['supplier', 'cost'] }] }],
    // The same fields as a unique and as an index, and an index in each order.
    [
      {
        unique: [{ fields: ['supplier', 'day'] }],
        indexes: [{ fields: ['supplier', 'day'] }, { fields: ['day', 'supplier'] }],
      },
    ],
    [{ unique: [], indexes: [] }],
  ])('%j is accepted', (options) => {
    expect(found(withOptions(options))).toEqual([]);
  });

  test.each([
    ['no field', { unique: [{ fields: [] }] }, 'unique[0].fields: CONFIG_INVALID_FIELD_LIST'],
    [
      'one field, which is "unique: true" on the field',
      { unique: [{ fields: ['sku'] }] },
      'unique[0].fields: CONFIG_INVALID_FIELD_LIST',
    ],
    [
      'one field in an index',
      { indexes: [{ fields: ['day'] }] },
      'indexes[0].fields: CONFIG_INVALID_FIELD_LIST',
    ],
    [
      'a field named twice',
      { unique: [{ fields: ['sku', 'supplier', 'sku'] }] },
      'unique[0].fields[2]: CONFIG_INVALID_FIELD_LIST',
    ],
    [
      'a field the collection does not have',
      { indexes: [{ fields: ['supplier', 'price'] }] },
      'indexes[0].fields[1]: CONFIG_UNKNOWN_FIELD',
    ],
    [
      'a localized field in a unique',
      { unique: [{ fields: ['sku', 'teaser'] }] },
      'unique[0].fields[1]: CONFIG_LOCALIZED_FIELD_NOT_ALLOWED',
    ],
    [
      'a localized field in an index',
      { indexes: [{ fields: ['teaser', 'day'] }] },
      'indexes[0].fields[0]: CONFIG_LOCALIZED_FIELD_NOT_ALLOWED',
    ],
    [
      'a boolean in a unique',
      { unique: [{ fields: ['supplier', 'done'] }] },
      'unique[0].fields[1]: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
    ],
    [
      'a boolean in an index',
      { indexes: [{ fields: ['done', 'day'] }] },
      'indexes[0].fields[0]: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
    ],
    [
      'a private field in a unique',
      { unique: [{ fields: ['supplier', 'cost'] }] },
      'unique[0].fields[1]: CONFIG_PRIVATE_UNIQUE_FIELD',
    ],
    [
      'two uniques over the same fields, in another order',
      { unique: [{ fields: ['sku', 'supplier'] }, { fields: ['supplier', 'sku'] }] },
      'unique[1]: CONFIG_DUPLICATE_CONSTRAINT',
    ],
    [
      'two indexes with the same order',
      { indexes: [{ fields: ['supplier', 'day'] }, { fields: ['supplier', 'day'] }] },
      'indexes[1]: CONFIG_DUPLICATE_CONSTRAINT',
    ],
  ])('%s is refused', (_what, options, expected) => {
    expect(found(withOptions(options))).toEqual([expected]);
  });

  // ADR 0190: a collection without drafts has one table, so the reason of
  // ADR 0157 (the constraint must hold in "published" too) is absent there.
  // With drafts it stays refused: the table above holds that case.
  test('a private field in a unique is accepted in a collection without drafts, and refused with them', () => {
    const options = { unique: [{ fields: ['supplier', 'cost'] }] };
    expect(found(withOptions(options, false))).toEqual([]);
    expect(found(withOptions(options, true))).toEqual([
      'unique[0].fields[1]: CONFIG_PRIVATE_UNIQUE_FIELD',
    ]);
  });

  test('more than eight fields are refused', () => {
    const many = Object.fromEntries(
      Array.from({ length: 9 }, (_unused, index) => [
        `f${index}`,
        { id: `fld_aaaaaab${'abcdefghi'[index] ?? ''}`, type: 'integer' },
      ]),
    ) as FieldDefinitions;
    const fields = Object.keys(many);
    expect(found(collection({ fields: many, unique: [{ fields }] }))).toEqual([
      'unique[0].fields: CONFIG_INVALID_FIELD_LIST',
    ]);
    expect(found(collection({ fields: many, unique: [{ fields: fields.slice(0, 8) }] }))).toEqual(
      [],
    );
  });

  // Not options yet (ADR 0157): a condition waits for open question 8, and
  // a scope for the constraints over localized fields.
  test.each(['where', 'scope'])('"%s" on an entry is refused as an unknown option', (option) => {
    const entry = { fields: ['sku', 'supplier'], [option]: {} };
    for (const options of [{ unique: [entry] }, { indexes: [entry] }]) {
      const problems = found(withOptions(options));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^(unique|indexes)\[0\](\.\w+)?: CONFIG_UNKNOWN_OPTION$/);
    }
  });

  test('each entry gets its own problems, and one refused entry does not hide the next', () => {
    expect(
      found(
        withOptions({
          unique: [{ fields: ['sku'] }, { fields: ['supplier', 'nothing'] }],
          indexes: [{ fields: ['done', 'teaser'] }],
        }),
      ),
    ).toEqual([
      'unique[0].fields: CONFIG_INVALID_FIELD_LIST',
      'unique[1].fields[1]: CONFIG_UNKNOWN_FIELD',
      'indexes[0].fields[0]: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
      'indexes[0].fields[1]: CONFIG_LOCALIZED_FIELD_NOT_ALLOWED',
    ]);
  });

  test('a message names the fields of the collection, and never a value', () => {
    const [problem] = validateCollections(
      [withOptions({ unique: [{ fields: ['sku', 'price'] }] })],
      options,
    );
    expect(problem?.message).toContain('There is no field named "price"');
    expect(problem?.message).toContain('"sku"');
  });
});

describe('two entries that would get one name in the database', () => {
  const fields = new Map<string, FieldDefinition>([
    ['a', { id: 'fld_aaaaaaab', type: 'integer' }],
    ['b', { id: 'fld_aaaaaaac', type: 'integer' }],
    ['c', { id: 'fld_aaaaaaad', type: 'integer' }],
  ]);
  const check = (nameOf?: Parameters<typeof checkComposites>[2]): string[] => {
    const problems: string[] = [];
    checkComposites(
      {
        id: 'col_aaaaaaaa',
        drafts: true,
        unique: [{ fields: ['a', 'b'] }, { fields: ['b', 'c'] }],
      },
      {
        fields,
        fieldNames: [...fields.keys()],
        report: (path, code, message) => problems.push(`${path}: ${code}: ${message}`),
      },
      nameOf,
    );
    return problems;
  };

  test('with the real names there is no problem', () => {
    expect(check()).toEqual([]);
  });

  // SHA-256 will not make two identities meet for a test, so the names are handed in.
  test('is a problem that names both, never one object written over the other', () => {
    const problems = check(() => 'col_aaaaaaaa_000000000000_key');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^unique\[1\]: CONFIG_DUPLICATE_CONSTRAINT: /);
    expect(problems[0]).toContain('unique[0]');
    expect(problems[0]).toContain('"col_aaaaaaaa_000000000000_key"');
  });
});
