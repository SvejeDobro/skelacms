import { describe, expect, test } from 'vitest';

import { checkSourceText } from './check-source-text.ts';
import { type FilledIds, fillMissingIds } from './fill-missing-ids.ts';

const IMPORT = "import { defineCollection } from '@skelacms/core';";
const ID_SHAPE = /^(col|fld)_[abcdefghijkmnpqrstuvwxyz23456789]{8}$/;

function fill(text: string): FilledIds {
  return fillMissingIds(text, () => false);
}

/**
 * The filled text with each generated id replaced by its prefix and its
 * number, "col_#1" or "fld_#2", so that a test can write out what it expects.
 */
function filled(text: string): string {
  const result = fill(text);
  let masked = result.text;
  result.addedIds.forEach((id, index) => {
    expect(id).toMatch(ID_SHAPE);
    masked = masked.replace(id, `${id.slice(0, 4)}#${index + 1}`);
  });
  return masked;
}

describe('a definition written one option per line', () => {
  const text = `${IMPORT}

export const notes = defineCollection({
  schemaVersion: 1,
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    title: {
      type: 'text',
      maxLength: 200,
    },
    body: {
      type: 'text',
    },
  },
});
`;

  test('the collection gets its id after schemaVersion, and each field as its first option', () => {
    expect(filled(text)).toBe(`${IMPORT}

export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_#1',
  name: 'notes',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  drafts: true,
  fields: {
    title: {
      id: 'fld_#2',
      type: 'text',
      maxLength: 200,
    },
    body: {
      id: 'fld_#3',
      type: 'text',
    },
  },
});
`);
  });

  test('the added ids are returned in the order of the file, all different', () => {
    const { addedIds } = fill(text);

    expect(addedIds.map((id) => id.slice(0, 4))).toEqual(['col_', 'fld_', 'fld_']);
    expect(new Set(addedIds).size).toBe(3);
  });

  test('a second run changes nothing', () => {
    const once = fill(text);
    const twice = fill(once.text);

    expect(twice.text).toBe(once.text);
    expect(twice.addedIds).toEqual([]);
  });

  test('the result passes the source check', () => {
    expect(checkSourceText(fill(text).text, 'notes/collection.ts')).toEqual([]);
  });
});

describe('only what is missing is added', () => {
  test('a file with every id is returned as the same string', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: { title: { id: 'fld_aaaaaaab', type: 'text' } },
});
`;

    expect(fill(text)).toEqual({ text, addedIds: [] });
  });

  test('an existing id is never changed, even a wrong one', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'not an id',
  fields: {
    title: { 'id': '', type: 'text' },
    body: { type: 'text' },
  },
});
`;

    expect(filled(text)).toBe(text.replace('body: { type', "body: { id: 'fld_#1', type"));
  });

  test('a new field in a collection that has ids gets the only new id', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text' },
    summary: { type: 'text', multiline: true },
  },
});
`;

    expect(filled(text)).toBe(text.replace('summary: { type', "summary: { id: 'fld_#1', type"));
  });
});

describe('formatting and comments are kept', () => {
  test('comments stay with the lines they belong to', () => {
    const text = `// The notes of the editors.
${IMPORT}

/** One note. */
export const notes = defineCollection({
  // The format version.
  schemaVersion: 1, // never changes by hand
  /* The API name. */
  name: 'notes',
  fields: {
    // The headline.
    title: { // shown in lists
      // Plain text.
      type: 'text', /* short */
    },
    body: {
      /* A block comment
         over two lines. */
      type: 'text',
    },
  },
});
`;

    expect(filled(text)).toBe(`// The notes of the editors.
${IMPORT}

/** One note. */
export const notes = defineCollection({
  // The format version.
  schemaVersion: 1, // never changes by hand
  id: 'col_#1',
  /* The API name. */
  name: 'notes',
  fields: {
    // The headline.
    title: { // shown in lists
      id: 'fld_#2',
      // Plain text.
      type: 'text', /* short */
    },
    body: {
      id: 'fld_#3',
      /* A block comment
         over two lines. */
      type: 'text',
    },
  },
});
`);
  });

  test('a block comment that starts on the line of the brace is not cut in two', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: {
    title: { /* a comment
      that goes on */
      type: 'text',
    },
  },
});
`;

    expect(filled(text)).toBe(`${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: {
    title: { /* a comment
      that goes on */
      id: 'fld_#1',
      type: 'text',
    },
  },
});
`);
    expect(checkSourceText(fill(text).text, 'notes/collection.ts')).toEqual([]);
  });

  test('unusual indentation, tabs and missing trailing commas are left as they are', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
\tschemaVersion: 1,
\tname: 'notes',
\tfields: {
\t\ttitle: {
\t\t\t\ttype: 'text'
\t\t},
        body:   {type:'text'}
\t}
})
`;

    expect(filled(text)).toBe(`${IMPORT}
export const notes = defineCollection({
\tschemaVersion: 1,
\tid: 'col_#1',
\tname: 'notes',
\tfields: {
\t\ttitle: {
\t\t\t\tid: 'fld_#2',
\t\t\t\ttype: 'text'
\t\t},
        body:   {id: 'fld_#3', type:'text'}
\t}
})
`);
  });

  test('Windows line endings are kept', () => {
    const text = [
      IMPORT,
      'export const notes = defineCollection({',
      '  schemaVersion: 1,',
      '  fields: {',
      '    title: {',
      "      type: 'text',",
      '    },',
      '  },',
      '});',
      '',
    ].join('\r\n');

    const result = filled(text);

    expect(result).toContain("  schemaVersion: 1,\r\n  id: 'col_#1',\r\n  fields: {");
    expect(result).toContain("    title: {\r\n      id: 'fld_#2',\r\n      type: 'text',");
    expect(result.replaceAll('\r\n', '')).not.toContain('\n');
  });

  test('a file written with double quotes gets double quotes', () => {
    const text = `import { defineCollection } from "@skelacms/core";
export const notes = defineCollection({
  schemaVersion: 1,
  fields: { title: { type: "text" } },
});
`;

    expect(filled(text)).toContain('  id: "col_#1",');
    expect(filled(text)).toContain('title: { id: "fld_#2", type: "text" }');
  });
});

describe('where the id goes when the usual place is not there', () => {
  test('a definition on one line', () => {
    const text = `${IMPORT}
export const notes = defineCollection({ schemaVersion: 1, name: 'notes', fields: { title: { type: 'text' } } });
`;

    expect(filled(text)).toBe(`${IMPORT}
export const notes = defineCollection({ schemaVersion: 1, id: 'col_#1', name: 'notes', fields: { title: { id: 'fld_#2', type: 'text' } } });
`);
  });

  test('without schemaVersion, or with it as the last option, the id is the first option', () => {
    const withoutVersion = `${IMPORT}
export const notes = defineCollection({
  name: 'notes',
  fields: {},
});
`;
    const versionLast = `${IMPORT}
export const notes = defineCollection({
  fields: {},
  schemaVersion: 1
});
`;

    expect(filled(withoutVersion)).toContain(
      "defineCollection({\n  id: 'col_#1',\n  name: 'notes',",
    );
    expect(filled(versionLast)).toContain("defineCollection({\n  id: 'col_#1',\n  fields: {},");
  });

  test('an empty field and an empty definition', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: {
    title: {},
    body: {
      // to be decided
    },
  },
});
`;

    expect(filled(text)).toContain("title: { id: 'fld_#1' },");
    expect(filled(text)).toContain("body: { id: 'fld_#2',\n      // to be decided\n    },");
    expect(filled(`${IMPORT}\nexport const notes = defineCollection({});\n`)).toContain(
      "defineCollection({ id: 'col_#1' });",
    );
  });
});

describe('ids that are taken', () => {
  const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  fields: {
    title: { id: 'fld_aaaaaaab', type: 'text' },
    body: { type: 'text' },
  },
});
`;

  test('every candidate is checked against the ids the caller knows', () => {
    const refused: string[] = [];
    const result = fillMissingIds(text, (id) => {
      if (refused.length < 2) {
        refused.push(id);
        return true;
      }
      return false;
    });

    expect(refused).toHaveLength(2);
    expect(result.addedIds).toHaveLength(1);
    expect(refused).not.toContain(result.addedIds[0]);
  });

  test('the caller is not asked about a file that needs no id', () => {
    const complete = text.replace('body: { type', "body: { id: 'fld_aaaaaaac', type");
    let asked = 0;

    fillMissingIds(complete, () => {
      asked += 1;
      return false;
    });

    expect(asked).toBe(0);
  });
});

describe('files that are left alone', () => {
  test.each([
    ['a file that does not parse', `${IMPORT}\nexport const notes = defineCollection({ fields: { `],
    ['a file without a definition', 'export const notes = { fields: { title: {} } };\n'],
    [
      'a definition that is not an object',
      `${IMPORT}\nexport const notes = defineCollection(options);\n`,
    ],
    ['an empty file', ''],
  ])('%s is returned unchanged', (_name, text) => {
    expect(fill(text)).toEqual({ text, addedIds: [] });
  });

  test('what is not a field written as an object gets no id', () => {
    const text = `${IMPORT}
export const notes = defineCollection({
  schemaVersion: 1,
  id: 'col_aaaaaaaa',
  labels: { singular: { en: 'Note' }, plural: { en: 'Notes' } },
  search: { fields: [{ field: 'title', weight: 'A' }] },
  fields: {
    title: makeField(),
    ...shared,
    body: { type: 'enum', options: [{ value: 'a' }] },
  },
});
`;

    expect(filled(text)).toBe(text.replace('body: { type', "body: { id: 'fld_#1', type"));
  });
});
