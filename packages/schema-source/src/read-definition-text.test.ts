import { describe, expect, test } from 'vitest';

import { readDefinitionText } from './read-definition-text.ts';

const IMPORT = "import { defineCollection } from '@skelacms/core';";

/** Reads a definition file whose object is the given text. */
function read(object: string): unknown {
  const { issues, definition } = readDefinitionText(
    `${IMPORT}\nexport const notes = defineCollection(${object});\n`,
    'notes/collection.ts',
  );
  expect(issues).toEqual([]);
  return definition;
}

// In every test below the expected value is the same literal, written as
// JavaScript. What the engine makes of it is what an import would give.

describe('the value read from the text is the value an import would give', () => {
  test('a definition as it is usually written', () => {
    const definition = read(`{
  // The format version.
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'notes',
  labels: { singular: { en: 'Note', hr: 'Bilješka' }, plural: { en: 'Notes' } },
  drafts: true, /* inline */
  versions: false,
  defaultSort: [{ field: 'title', direction: 'asc' }],
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 200, description: null },
  },
}`);

    expect(definition).toEqual({
      schemaVersion: 1,
      id: 'col_aaaaaaaa',
      name: 'notes',
      labels: { singular: { en: 'Note', hr: 'Bilješka' }, plural: { en: 'Notes' } },
      drafts: true,
      versions: false,
      defaultSort: [{ field: 'title', direction: 'asc' }],
      fields: {
        title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 200, description: null },
      },
    });
  });

  test('numbers, in every way they can be written', () => {
    const literal =
      '[0, 1.5, -2, .5, 5., 1e3, 1E-7, 1e21, 0x10, 0XfF, 0o17, 0b101, 1_000_000, -0x10, 0.1, 9007199254740993, -0]';

    // 9007199254740993 cannot be stored exactly. Both readings round it to ...992.
    expect(read(`{ n: ${literal} }`)).toEqual({
      // prettier-ignore
      n: [0, 1.5, -2, .5, 5., 1e3, 1E-7, 1e21, 0x10, 0XfF, 0o17, 0b101, 1_000_000, -0x10, 0.1, 9007199254740992, -0],
    });
    // toEqual does not tell 0 from -0. The serialization writes both as 0, but the reading keeps the sign.
    expect(Object.is((read('{ n: [-0] }') as { n: number[] }).n[0], -0)).toBe(true);
  });

  test('strings with escapes, in all three kinds of quotes', () => {
    // String.raw keeps the backslashes, so the text below is what the file contains.
    const definition = read(
      String.raw`{ a: 'it\'s', b: "say \"hi\"", d: 'tab\tnew\nline', e: '\x41\u0042\u{1F600}', f: 'back\\slash', g: 'line \
continued', h: '' }`,
    );

    expect(definition).toEqual({
      a: "it's",
      b: 'say "hi"',
      d: 'tab\tnew\nline',
      e: 'AB😀',
      f: 'back\\slash',
      g: 'line continued',
      h: '',
    });
    expect(read('{ c: `plain template`, d: `with \\n and \\` inside` }')).toEqual({
      c: 'plain template',
      d: 'with \n and ` inside',
    });
  });

  test('keys written as names and as strings', () => {
    expect(read('{ plain: 1, \'quoted-key\': 2, "double": 3, $dollar: 4, _under: 5 }')).toEqual({
      plain: 1,
      'quoted-key': 2,
      double: 3,
      $dollar: 4,
      _under: 5,
    });
  });

  test('the order of the keys is the order in which they are written', () => {
    const definition = read('{ zebra: 1, apple: 2, mango: { z: 1, a: 2 } }') as Record<
      string,
      unknown
    >;

    expect(Object.keys(definition)).toEqual(['zebra', 'apple', 'mango']);
    expect(Object.keys(definition['mango'] as object)).toEqual(['z', 'a']);
    expect(JSON.stringify(definition)).toBe('{"zebra":1,"apple":2,"mango":{"z":1,"a":2}}');
  });

  test('keys that look like array indices come first, as JavaScript orders them', () => {
    // The value check refuses such names. The reading still has to agree with an import.
    const definition = read("{ b: 1, '10': 2, a: 3, '2': 4 }") as object;

    // prettier-ignore
    expect(Object.keys(definition)).toEqual(Object.keys({ b: 1, '10': 2, a: 3, '2': 4 }));
    expect(Object.keys(definition)).toEqual(['2', '10', 'b', 'a']);
  });

  test('nested lists and empty structures', () => {
    expect(read('{ a: [], b: {}, c: [[1, [2]], { d: [{}] }], e: [null, true, false] }')).toEqual({
      a: [],
      b: {},
      c: [[1, [2]], { d: [{}] }],
      e: [null, true, false],
    });
  });

  test('objects are plain objects and lists are arrays', () => {
    const definition = read('{ a: { b: [1] } }') as { a: { b: unknown } };

    expect(Object.getPrototypeOf(definition)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(definition.a)).toBe(Object.prototype);
    expect(Array.isArray(definition.a.b)).toBe(true);
  });
});

describe('a file that fails the source check has no value', () => {
  test.each([
    [
      'a computed value',
      `${IMPORT}\nexport const notes = defineCollection({ name: makeName() });\n`,
    ],
    [
      'another statement',
      `${IMPORT}\nconsole.log('ran');\nexport const notes = defineCollection({});\n`,
    ],
    ['a file that does not parse', `${IMPORT}\nexport const notes = defineCollection({`],
    ['a file without a definition', 'export const notes = {};\n'],
  ])('%s', (_name, text) => {
    const { issues, definition } = readDefinitionText(text, 'notes/collection.ts');

    expect(issues.length).toBeGreaterThan(0);
    expect(issues[0]?.position?.file).toBe('notes/collection.ts');
    expect(definition).toBeUndefined();
  });
});

describe('the check and the reading are one traversal', () => {
  test('one bad value anywhere leaves no value at all, not a value with a hole', () => {
    const { issues, definition } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection({ name: 'notes', fields: { title: { maxLength: limit() } }, list: [1, ...more] });\n`,
      'notes/collection.ts',
    );

    expect(issues.map((issue) => issue.path)).toEqual(['fields.title.maxLength', 'list[1]']);
    expect(definition).toBeUndefined();
  });

  test('a key written twice is reported and gives no value', () => {
    const { issues, definition } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection({ name: 'a', name: 'b' });\n`,
      'notes/collection.ts',
    );

    expect(issues.map((issue) => issue.code)).toEqual(['CONFIG_SOURCE_DUPLICATE_KEY']);
    expect(definition).toBeUndefined();
  });
});

describe('nothing is resolved or run', () => {
  test('the value is read although nothing here can resolve the import', () => {
    // No module is loaded: the reading knows what defineCollection from
    // @skelacms/core does, and the source check allows no other module.
    expect(read("{ name: 'notes' }")).toEqual({ name: 'notes' });
  });

  test('defineCollection from another module has no value: what it returns cannot be known', () => {
    const { issues, definition } = readDefinitionText(
      "import { defineCollection } from './my-define.ts';\nexport const notes = defineCollection({ name: 'notes' });\n",
      'notes/collection.ts',
    );

    expect(issues.map((issue) => issue.code)).toEqual(['CONFIG_SOURCE_UNEXPECTED_STATEMENT']);
    expect(definition).toBeUndefined();
  });
});
