import { describe, expect, test } from 'vitest';

import { readDefinitionText } from './read-definition-text.ts';

const IMPORT = "import { defineCollection } from '@skelacms/core';";

/** Reads a definition file whose object is the given text. */
function read(object: string): unknown {
  const { problems, definition } = readDefinitionText(
    `${IMPORT}\nexport const notes = defineCollection(${object});\n`,
    'notes/collection.ts',
  );
  expect(problems).toEqual([]);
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
      '[0, 1.5, -2, .5, 5., 1e3, 1E-7, 1e21, 0x10, 0XfF, 0o17, 0b101, 1_000_000, -0x10, 0.1, 9007199254740991, -9007199254740991, 1.7976931348623157e308, 0.30000000000000004, -0]';

    // The largest whole numbers that are stored exactly are in the list. One more is refused, below.
    expect(read(`{ n: ${literal} }`)).toEqual({
      // prettier-ignore
      n: [0, 1.5, -2, .5, 5., 1e3, 1E-7, 1e21, 0x10, 0XfF, 0o17, 0b101, 1_000_000, -0x10, 0.1, 9007199254740991, -9007199254740991, 1.7976931348623157e308, 0.30000000000000004, -0],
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
    const { problems, definition } = readDefinitionText(text, 'notes/collection.ts');

    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]?.position?.file).toBe('notes/collection.ts');
    expect(definition).toBeUndefined();
  });
});

describe('what an import would not give is not read either', () => {
  const file = (first: string, object: string): string =>
    `${first}\nexport const notes = defineCollection(${object});\n`;

  test.each([
    ['one past the largest safe integer', '9007199254740992'],
    ['a number JavaScript would round to its neighbour', '9007199254740993'],
    ['the same with separators', '9_007_199_254_740_993'],
    ['a negative one', '-9007199254740993'],
    ['in hexadecimal', '0x20000000000001'],
  ])('a whole number that cannot be stored exactly is refused: %s', (_name, number) => {
    const { problems, definition } = readDefinitionText(
      file(IMPORT, `{ maxLength: ${number} }`),
      'notes/collection.ts',
    );

    expect(problems.map((problem) => `${problem.path}: ${problem.code}`)).toEqual([
      'maxLength: CONFIG_SOURCE_NOT_A_LITERAL',
    ]);
    expect(problems[0]?.message).toContain('cannot be stored exactly');
    expect(problems[0]?.message).toContain('9007199254740991');
    expect(definition).toBeUndefined();
  });

  test('with a decimal point or an exponent, rounding is expected and the number is read', () => {
    // 9007199254740993.0 is stored as its neighbour ...992, here and in an import.
    expect(read('{ n: [9007199254740993.0, 1e21, 0.1, 1.5e300] }')).toEqual({
      n: [9007199254740992, 1e21, 0.1, 1.5e300],
    });
  });

  test('a second import of defineCollection is refused: importing the file would be a syntax error', () => {
    const { problems, definition } = readDefinitionText(
      file(`${IMPORT}\n${IMPORT}`, "{ name: 'notes' }"),
      'notes/collection.ts',
    );

    expect(
      problems.map(
        (problem) =>
          `${problem.code} @${problem.position?.line ?? 0}:${problem.position?.column ?? 0}`,
      ),
    ).toEqual(['CONFIG_SOURCE_UNEXPECTED_STATEMENT @2:1']);
    expect(problems[0]?.message).toContain('exactly one import');
    expect(definition).toBeUndefined();
  });

  test('a file without the import is refused: importing it would not know defineCollection', () => {
    const { problems, definition } = readDefinitionText(
      "export const notes = defineCollection({ name: 'notes' });\n",
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_SOURCE_NOT_A_DEFINITION']);
    expect(problems[0]?.message).toContain("import { defineCollection } from '@skelacms/core'");
    expect(definition).toBeUndefined();
  });
});

describe('problems name the collection', () => {
  test.each([
    ['a name', "{ name: 'notes', drafts: isDraft() }"],
    ['a string', "{ 'name': 'notes', drafts: isDraft() }"],
    ['a string in double quotes', '{ "name": "notes", drafts: isDraft() }'],
  ])('when the key "name" is written as %s', (_name, object) => {
    const { problems } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection(${object});\n`,
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.collection)).toEqual(['notes']);
  });

  test('and the file when the collection has no name', () => {
    const { problems } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection({ drafts: isDraft() });\n`,
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.collection)).toEqual(['(notes/collection.ts)']);
  });
});

describe('the check and the reading are one traversal', () => {
  test('one bad value anywhere leaves no value at all, not a value with a hole', () => {
    const { problems, definition } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection({ name: 'notes', fields: { title: { maxLength: limit() } }, list: [1, ...more] });\n`,
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.path)).toEqual(['fields.title.maxLength', 'list[1]']);
    expect(definition).toBeUndefined();
  });

  test('a key written twice is reported and gives no value', () => {
    const { problems, definition } = readDefinitionText(
      `${IMPORT}\nexport const notes = defineCollection({ name: 'a', name: 'b' });\n`,
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_SOURCE_DUPLICATE_KEY']);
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
    const { problems, definition } = readDefinitionText(
      "import { defineCollection } from './my-define.ts';\nexport const notes = defineCollection({ name: 'notes' });\n",
      'notes/collection.ts',
    );

    expect(problems.map((problem) => problem.code)).toEqual(['CONFIG_SOURCE_UNEXPECTED_STATEMENT']);
    expect(definition).toBeUndefined();
  });
});
