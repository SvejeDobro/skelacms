import { describe, expect, test } from 'vitest';

import { checkSourceText } from './check-source-text.ts';

const IMPORT = "import { defineCollection } from '@skelacms/core';";

/** A definition file whose object has the given extra lines. */
function file(extra = '', before = ''): string {
  return `${IMPORT}
${before}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', maxLength: 200 },
  },
${extra}
});
`;
}

/** The problems as "path: CODE @line:column". */
function found(text: string): string[] {
  return checkSourceText(text, 'notes/collection.ts').map(
    (problem) =>
      `${problem.path}: ${problem.code} @${problem.position?.line ?? 0}:${problem.position?.column ?? 0}`,
  );
}

function codes(text: string): string[] {
  return checkSourceText(text, 'notes/collection.ts').map(
    (problem) => `${problem.path}: ${problem.code}`,
  );
}

describe('valid definition files', () => {
  test('a definition written with literals only', () => {
    expect(checkSourceText(file(), 'notes/collection.ts')).toEqual([]);
  });

  test('every kind of literal is accepted', () => {
    const text = file(`
  versions: false,
  branchable: null,
  search: { fields: [{ field: 'title', weight: \`A\` }] },
  defaultSort: [],
  'quoted-key': -1.5,
  big: 1e21,
`);

    expect(checkSourceText(text, 'notes/collection.ts')).toEqual([]);
  });

  test('comments and blank lines do not matter', () => {
    const text = `// The notes of the editors.
${IMPORT}

/** One note. */
export const notes = defineCollection({
  // The format version.
  schemaVersion: 1, /* inline */
  fields: {},
});
`;

    expect(checkSourceText(text, 'notes/collection.ts')).toEqual([]);
  });
});

describe('what a problem contains', () => {
  test('the collection, the path, the code, a message and the position in the file', () => {
    const problems = checkSourceText(file('  titleField: getTitleField(),'), 'notes/collection.ts');

    expect(problems).toEqual([
      {
        collection: 'notes',
        path: 'titleField',
        code: 'CONFIG_SOURCE_NOT_A_LITERAL',
        message:
          'A definition contains literals only: strings, numbers, true, false, null, lists and objects. Found a function call.',
        position: { file: 'notes/collection.ts', line: 12, column: 15 },
      },
    ]);
  });

  test('every problem is reported, not only the first', () => {
    const text = file(`
  titleField: TITLE,
  defaultSort: [...sorts],
  labels: { singular: {} },
`);

    expect(codes(text)).toEqual([
      'titleField: CONFIG_SOURCE_NOT_A_LITERAL',
      'defaultSort[0]: CONFIG_SOURCE_NOT_A_LITERAL',
      'labels: CONFIG_SOURCE_DUPLICATE_KEY',
    ]);
  });
});

describe('values that are not literals', () => {
  test.each([
    ['a function call', 'createId()', 'a function call'],
    ['a constructor call', 'new Date()', 'a function call'],
    ['a variable', 'TITLE', 'a reference to "TITLE"'],
    ['a property of a variable', 'config.title', 'a reference to "config.title"'],
    ['an element of a variable', "config['title']", `a reference to "config['title']"`],
    [
      'a template string with an expression',
      '`${prefix}title`',
      'a template string with an expression in it',
    ],
    ['a function', '() => 1', 'a function'],
    ['a calculation', '10 * 20', 'a computed expression'],
    ['string concatenation', "'ti' + 'tle'", 'a computed expression'],
    ['a condition', "isProduction ? 'a' : 'b'", 'a conditional expression'],
    [
      '"as const"',
      "'title' as const",
      'a type assertion; "as const" is not needed in a definition',
    ],
    ['a regular expression', '/^[a-z]+$/', 'a regular expression; write a pattern as a string'],
    ['a bigint', '10n', 'a bigint'],
    ['parentheses', "('title')", 'an expression in parentheses'],
    ['undefined', 'undefined', '"undefined"; leave the option out to give it no value'],
    ['a number too large to store', '1e999', 'a number that is too large to store'],
    ['a negative number too large to store', '-1e999', 'a number that is too large to store'],
    ['a negated variable', '-limit', '"-limit"'],
    ['a logical not', '!true', '"!true"'],
  ])('%s', (_description, value, foundText) => {
    const problems = checkSourceText(file(`  titleField: ${value},`), 'notes/collection.ts');

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ path: 'titleField', code: 'CONFIG_SOURCE_NOT_A_LITERAL' });
    expect(problems[0]?.message).toContain(`Found ${foundText}.`);
  });

  test('deep inside the definition, with the path to it', () => {
    const text = `${IMPORT}

export const notes = defineCollection({
  name: 'notes',
  fields: {
    status: {
      id: 'fld_aaaaaaab',
      type: 'enum',
      options: [{ value: 'idea' }, { value: READY, label: { en: translate('Ready') } }],
    },
  },
});
`;

    expect(found(text)).toEqual([
      'fields.status.options[1].value: CONFIG_SOURCE_NOT_A_LITERAL @9:45',
      'fields.status.options[1].label.en: CONFIG_SOURCE_NOT_A_LITERAL @9:65',
    ]);
  });
});

describe('objects and lists that are not written out', () => {
  test('a spread in an object', () => {
    expect(codes(file('  ...shared,'))).toEqual([': CONFIG_SOURCE_NOT_A_LITERAL']);
  });

  test('a spread of shared fields, the case the rule exists for', () => {
    const text = `${IMPORT}

export const notes = defineCollection({
  name: 'notes',
  fields: { title: { id: 'fld_aaaaaaab', type: 'text' }, ...seoFields },
});
`;
    const problems = checkSourceText(text, 'notes/collection.ts');

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({ path: 'fields', code: 'CONFIG_SOURCE_NOT_A_LITERAL' });
    expect(problems[0]?.message).toContain('Found a spread ("...").');
  });

  test('a spread or a gap in a list', () => {
    expect(
      codes(file("  defaultSort: [...sorts, , { field: 'title', direction: 'asc' }],")),
    ).toEqual([
      'defaultSort[0]: CONFIG_SOURCE_NOT_A_LITERAL',
      'defaultSort[1]: CONFIG_SOURCE_NOT_A_LITERAL',
    ]);
  });

  test('a shorthand property', () => {
    expect(codes(file('  titleField,'))).toEqual(['titleField: CONFIG_SOURCE_NOT_A_LITERAL']);
  });

  test('a computed key', () => {
    expect(codes(file("  [KEY]: 'title',"))).toEqual([': CONFIG_SOURCE_NOT_A_LITERAL']);
  });

  test('a numeric key', () => {
    expect(codes(file("  1: 'title',"))).toEqual([': CONFIG_SOURCE_NOT_A_LITERAL']);
  });

  test('a method or a getter', () => {
    expect(
      codes(file("  titleField() { return 'title'; },\n  get search() { return null; },")),
    ).toEqual([': CONFIG_SOURCE_NOT_A_LITERAL', ': CONFIG_SOURCE_NOT_A_LITERAL']);
  });
});

describe('keys the value check cannot see', () => {
  test('a "__proto__" key at the top', () => {
    const problems = checkSourceText(
      file('  __proto__: { drafts: false },'),
      'notes/collection.ts',
    );

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      collection: 'notes',
      path: '__proto__',
      code: 'CONFIG_SOURCE_PROTO_KEY',
      position: { file: 'notes/collection.ts', line: 12, column: 3 },
    });
  });

  test('a "__proto__" key anywhere, quoted or not', () => {
    const text = `${IMPORT}

export const notes = defineCollection({
  name: 'notes',
  labels: { singular: { en: 'Note', '__proto__': { hr: 'x' } } },
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', __proto__: null },
  },
});
`;

    expect(codes(text)).toEqual([
      'labels.singular.__proto__: CONFIG_SOURCE_PROTO_KEY',
      'fields.title.__proto__: CONFIG_SOURCE_PROTO_KEY',
    ]);
  });

  test('"__proto__" really does vanish from the value, which is why it is checked here', () => {
    const value = { name: 'notes', __proto__: { drafts: false } };

    expect(Object.keys(value)).toEqual(['name']);
  });

  test('the same key twice in one object', () => {
    const text = `${IMPORT}

export const notes = defineCollection({
  name: 'notes',
  drafts: true,
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text', required: true, 'required': 'always' },
  },
  drafts: false,
});
`;

    expect(found(text)).toEqual([
      'fields.title.required: CONFIG_SOURCE_DUPLICATE_KEY @7:64',
      'drafts: CONFIG_SOURCE_DUPLICATE_KEY @9:3',
    ]);
  });

  test('the same key in two different objects is fine', () => {
    expect(codes(file("  search: { fields: [{ field: 'title', weight: 'A' }] },"))).toEqual([]);
  });
});

describe('the file around the definition', () => {
  test('another import', () => {
    const text = file('', "import { seoFields } from '../shared/seo.ts';");

    expect(found(text)).toEqual([': CONFIG_SOURCE_UNEXPECTED_STATEMENT @2:1']);
  });

  test.each([
    ["import core from '@skelacms/core';"],
    ["import * as core from '@skelacms/core';"],
    ["import { defineCollection as define } from '@skelacms/core';"],
    ["import { defineCollection, SCHEMA_VERSION } from '@skelacms/core';"],
    ["import type { defineCollection } from '@skelacms/core';"],
  ])('an import in another form: %s', (statement) => {
    const text = file().replace(IMPORT, statement);

    expect(codes(text)).toContain(': CONFIG_SOURCE_UNEXPECTED_STATEMENT');
  });

  test.each([
    ['a constant', "const TITLE = 'title';"],
    ['a function', 'function createId() { return 1; }'],
    ['a second export', "export const version = '1';"],
    ['a statement that does something', "console.log('loaded');"],
  ])('%s next to the definition', (_description, statement) => {
    const problems = checkSourceText(file('', statement), 'notes/collection.ts');

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatchObject({
      collection: 'notes',
      code: 'CONFIG_SOURCE_UNEXPECTED_STATEMENT',
    });
    expect(problems[0]?.message).toContain('Hooks and access control belong in their own files.');
  });

  test('a file without a definition', () => {
    expect(codes(`${IMPORT}\n`)).toEqual([': CONFIG_SOURCE_NOT_A_DEFINITION']);
    expect(codes('')).toEqual([': CONFIG_SOURCE_NOT_A_DEFINITION']);
  });

  test('a definition that is not exported', () => {
    expect(codes(file().replace('export const', 'const'))).toEqual([
      ': CONFIG_SOURCE_NOT_A_DEFINITION',
    ]);
  });

  test('a default export is not the form the conventions use', () => {
    const text = `${IMPORT}\n\nexport default defineCollection({ name: 'notes' });\n`;

    expect(codes(text)).toEqual([
      ': CONFIG_SOURCE_UNEXPECTED_STATEMENT',
      ': CONFIG_SOURCE_NOT_A_DEFINITION',
    ]);
  });

  test('two definitions in one file', () => {
    const text = `${file()}\nexport const tasks = defineCollection({ name: 'tasks' });\n`;

    expect(codes(text)).toEqual([
      ': CONFIG_SOURCE_UNEXPECTED_STATEMENT',
      ': CONFIG_SOURCE_NOT_A_DEFINITION',
    ]);
  });

  test.each([
    ['no argument', 'defineCollection()'],
    ['a variable as the argument', 'defineCollection(definition)'],
    ['two arguments', "defineCollection({ name: 'notes' }, {})"],
    ['a list as the argument', 'defineCollection([])'],
  ])('%s', (_description, call) => {
    expect(codes(`${IMPORT}\n\nexport const notes = ${call};\n`)).toEqual([
      ': CONFIG_SOURCE_NOT_A_DEFINITION',
    ]);
  });
});

describe('files that do not parse', () => {
  test('a syntax error is reported with its position, and nothing else is checked', () => {
    const text = `${IMPORT}\n\nexport const notes = defineCollection({\n  name: 'notes',\n  fields: {,\n});\n`;
    const problems = checkSourceText(text, 'notes/collection.ts');

    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) {
      expect(problem.code).toBe('CONFIG_SOURCE_SYNTAX_ERROR');
      expect(problem.collection).toBe('(notes/collection.ts)');
    }
    expect(problems[0]?.position).toEqual({ file: 'notes/collection.ts', line: 5, column: 12 });
  });

  test.each(['{', '<<<<<<< HEAD', 'export const = ;', '\u0000', 'defineCollection({'])(
    'the text %j is reported, and nothing throws',
    (text) => {
      const problems = checkSourceText(text, 'broken.ts');

      expect(problems.length).toBeGreaterThan(0);
    },
  );
});

describe('the name of the collection in a problem', () => {
  test('is the file name when the definition has no plain name', () => {
    const text = `${IMPORT}\n\nexport const notes = defineCollection({ name: NAME });\n`;

    expect(
      checkSourceText(text, 'notes/collection.ts').map((problem) => problem.collection),
    ).toEqual(['(notes/collection.ts)']);
  });
});

describe('where defineCollection comes from (ADR 0045)', () => {
  const definition = "export const notes = defineCollection({ name: 'notes' });\n";

  test.each([
    ['a relative path', "import { defineCollection } from './define.ts';"],
    ['another package', "import { defineCollection } from 'my-plugin';"],
    ['a path into the package', "import { defineCollection } from '@skelacms/core/src/index.ts';"],
    ['a name that only looks the same', "import { defineCollection } from '@skelacms/Core';"],
  ])(
    '%s is refused: only @skelacms/core is known to return the definition unchanged',
    (_name, line) => {
      const problems = checkSourceText(`${line}\n${definition}`, 'notes/collection.ts');

      expect(problems.map((problem) => `${problem.code} @${problem.position?.line ?? 0}`)).toEqual([
        'CONFIG_SOURCE_UNEXPECTED_STATEMENT @1',
      ]);
      expect(problems[0]?.message).toContain("from '@skelacms/core'");
    },
  );

  test('the module name may be written with either kind of quotes', () => {
    expect(
      checkSourceText(
        `import { defineCollection } from "@skelacms/core";\n${definition}`,
        'notes/collection.ts',
      ),
    ).toEqual([]);
  });
});
