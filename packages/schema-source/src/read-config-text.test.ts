import { describe, expect, test } from 'vitest';

import { definesCollection } from './defines-collection.ts';
import { readConfigText } from './read-config-text.ts';

const CORE = "import { defineConfig } from '@skelacms/core';";
const ARTICLES = "import { articles } from './collections/articles/collection.ts';";
const EXPORT =
  "export default defineConfig({ locales: ['hr', 'en'], defaultLocale: 'hr', collections: [articles] });";
const FILE = 'skelacms.config.ts';

const read = (text: string) => readConfigText(text, FILE);
const codes = (text: string): string[] => read(text).problems.map((problem) => problem.code);

describe('a configuration as it is written', () => {
  test('gives its settings, and its collections by the name and the module of their imports', () => {
    const reading = read(`${CORE}

${ARTICLES}
import { pages, authors } from "./collections/people.ts";

// The project.
export default defineConfig({
  locales: ['hr', 'en'], // two
  defaultLocale: 'hr',
  collections: [authors, articles, pages],
});
`);

    expect(reading.problems).toEqual([]);
    expect(reading.settings).toEqual({ locales: ['hr', 'en'], defaultLocale: 'hr' });
    expect(reading.collections).toEqual([
      {
        name: 'authors',
        specifier: './collections/people.ts',
        position: { file: FILE, line: 4, column: 1 },
      },
      {
        name: 'articles',
        specifier: './collections/articles/collection.ts',
        position: { file: FILE, line: 3, column: 1 },
      },
      {
        name: 'pages',
        specifier: './collections/people.ts',
        position: { file: FILE, line: 4, column: 1 },
      },
    ]);
  });

  test('says where every key and every element is, so that the value check can point at the file', () => {
    const { positions } = read(`${CORE}
${ARTICLES}
export default defineConfig({
  locales: ['hr',
    'en'],
  defaultLocale: 'hr',
  collections: [articles],
});
`);

    expect(positions.get('locales')).toEqual({ file: FILE, line: 4, column: 3 });
    expect(positions.get('locales[1]')).toEqual({ file: FILE, line: 5, column: 5 });
    expect(positions.get('defaultLocale')).toEqual({ file: FILE, line: 6, column: 3 });
    expect(positions.get('collections[0]')).toEqual({ file: FILE, line: 7, column: 17 });
  });

  test('a key it does not know is read like any other: judging it is the value check', () => {
    const reading = read(`${CORE}
export default defineConfig({ locales: ['hr'], delivery: { corsOrigins: ['https://shop.example'] }, collections: [] });
`);

    expect(reading.problems).toEqual([]);
    expect(reading.settings).toEqual({
      locales: ['hr'],
      delivery: { corsOrigins: ['https://shop.example'] },
    });
    expect(reading.collections).toEqual([]);
  });

  test('without "collections" it has none, which is not the same as an empty list', () => {
    const reading = read(`${CORE}\nexport default defineConfig({ locales: ['hr'] });\n`);

    expect(reading.problems).toEqual([]);
    expect(reading.collections).toBeUndefined();
  });
});

describe('nothing in a configuration runs', () => {
  test.each<[string, string]>([
    ['a call', "locales: makeLocales(), defaultLocale: 'hr', collections: [articles]"],
    ['a spread', "...base, locales: ['hr'], collections: [articles]"],
    ['a getter', "get locales() { return ['hr']; }, collections: [articles]"],
    ['a template with an expression', 'locales: [`${"h"}r`], collections: [articles]'],
    ['an environment variable', 'locales: [process.env.LOCALE], collections: [articles]'],
    ['a computed key', "['loc' + 'ales']: ['hr'], collections: [articles]"],
    ['a condition', "locales: true ? ['hr'] : ['en'], collections: [articles]"],
    ['a type assertion', "locales: ['hr'] as const, collections: [articles]"],
  ])('%s is not a literal', (_name, body) => {
    const reading = read(`${CORE}\n${ARTICLES}\nexport default defineConfig({ ${body} });\n`);

    expect(reading.problems.map((problem) => problem.code)).toContain(
      'CONFIG_SOURCE_NOT_A_LITERAL',
    );
    expect(reading.settings).toBeUndefined();
    expect(reading.collections).toBeUndefined();
  });

  test('a name stands for a value in one place only: as an element of "collections"', () => {
    for (const body of [
      "locales: ['hr'], defaultLocale: articles, collections: [articles]",
      'locales: [articles], collections: [articles]',
      "locales: ['hr'], collections: articles",
      "locales: ['hr'], collections: [[articles]]",
      "locales: ['hr'], collections: [{ definition: articles }]",
      "locales: ['hr'], collections: [articles], delivery: { collections: [articles] }",
      "locales: ['hr'], collections: [articles], articles",
    ]) {
      expect(
        codes(`${CORE}\n${ARTICLES}\nexport default defineConfig({ ${body} });\n`),
        body,
      ).toContain('CONFIG_SOURCE_NOT_A_LITERAL');
    }
  });

  test.each<[string, string]>([
    ['a package', "import { articles } from 'some-package';"],
    ['a built-in module', "import { articles } from 'node:fs';"],
    ['an absolute path', "import { articles } from '/etc/collection.ts';"],
    ['a URL', "import { articles } from 'https://example.com/collection.ts';"],
    ['a file URL', "import { articles } from 'file:///tmp/collection.ts';"],
    ['a default import', "import articles from './collections/articles/collection.ts';"],
    ['a namespace import', "import * as articles from './collections/articles/collection.ts';"],
    [
      'an import for its side effects',
      "import './collections/articles/collection.ts';\nimport { articles } from './a.ts';",
    ],
    [
      'a renamed import',
      "import { other as articles } from './collections/articles/collection.ts';",
    ],
    ['a type import', "import type { articles } from './collections/articles/collection.ts';"],
    [
      'an import with attributes',
      "import { articles } from './collections/articles/collection.ts' with { type: 'json' };",
    ],
    [
      'something else from the core',
      "import { defineCollection } from '@skelacms/core';\n" + ARTICLES,
    ],
    [
      'defineConfig from another module',
      "import { defineConfig } from './define.ts';\n" + ARTICLES,
    ],
    ['the same name twice', ARTICLES + "\nimport { articles } from './other.ts';"],
    ['an import that is not listed', ARTICLES + "\nimport { pages } from './pages.ts';"],
  ])('%s is not an import a configuration may have', (_name, imports) => {
    const reading = read(`${CORE}\n${imports}\n${EXPORT}\n`);

    expect(reading.problems.map((problem) => problem.code)).toContain(
      'CONFIG_SOURCE_UNEXPECTED_STATEMENT',
    );
    expect(reading.settings).toBeUndefined();
  });

  test.each<[string, string]>([
    ['a statement before the export', "console.log('loaded');"],
    ['a constant', "const locales = ['hr'];"],
    ['a function', 'function setup() {}'],
    ['a dynamic import', "await import('./setup.ts');"],
    ['a named export', 'export const extra = 1;'],
    ['a re-export', "export * from './collections/articles/collection.ts';"],
  ])('%s is refused', (_name, statement) => {
    expect(codes(`${CORE}\n${ARTICLES}\n${statement}\n${EXPORT}\n`)).toContain(
      'CONFIG_SOURCE_UNEXPECTED_STATEMENT',
    );
  });

  test.each<[string, string]>([
    ['no export', ''],
    ['an object without the call', "export default { locales: ['hr'], collections: [articles] };"],
    ['another function', "export default configure({ locales: ['hr'], collections: [articles] });"],
    [
      'a call on the result',
      "export default defineConfig({ locales: ['hr'], collections: [articles] }).extend();",
    ],
    [
      'two arguments',
      "export default defineConfig({ locales: ['hr'], collections: [articles] }, {});",
    ],
    ['a name as the argument', 'export default defineConfig(articles);'],
    [
      'a type argument',
      "export default defineConfig<['hr']>({ locales: ['hr'], collections: [articles] });",
    ],
    ['two default exports', EXPORT + '\n' + EXPORT],
    ['an assignment to module.exports', 'export = defineConfig({});'],
  ])('%s is not a configuration', (_name, exported) => {
    const found = codes(`${CORE}\n${ARTICLES}\n${exported}\n`);

    expect(
      found.includes('CONFIG_SOURCE_NOT_A_CONFIGURATION') ||
        found.includes('CONFIG_SOURCE_UNEXPECTED_STATEMENT') ||
        found.includes('CONFIG_SOURCE_SYNTAX_ERROR'),
      found.join(', '),
    ).toBe(true);
    expect(read(`${CORE}\n${ARTICLES}\n${exported}\n`).settings).toBeUndefined();
  });

  test('a file without the import of defineConfig is refused: importing it would call something else', () => {
    expect(codes(`${ARTICLES}\n${EXPORT}\n`)).toEqual(['CONFIG_SOURCE_NOT_A_CONFIGURATION']);
  });

  test('an element of "collections" that no import binds, or that is no name, is refused', () => {
    const element = (text: string): string[] =>
      codes(
        `${CORE}\n${ARTICLES}\nexport default defineConfig({ locales: ['hr'], collections: [articles, ${text}] });\n`,
      );

    expect(element('pages')).toEqual(['CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION']);
    expect(element("'articles'")).toEqual(['CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION']);
    expect(element("{ schemaVersion: 1, name: 'inline' }")).toEqual([
      'CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION',
    ]);
    expect(element('defineConfig')).toEqual(['CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION']);
    expect(
      codes(`${CORE}\nexport default defineConfig({ locales: ['hr'], collections: 'all' });\n`),
    ).toEqual(['CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION']);
  });

  test('a key written twice, a "__proto__" key and a syntax error are reported as in a definition', () => {
    const body = (text: string): string[] =>
      codes(`${CORE}\n${ARTICLES}\nexport default defineConfig({ ${text} });\n`);

    expect(body("locales: ['hr'], locales: ['en'], collections: [articles]")).toEqual([
      'CONFIG_SOURCE_DUPLICATE_KEY',
    ]);
    expect(body("locales: ['hr'], collections: [], collections: [articles]")).toContain(
      'CONFIG_SOURCE_DUPLICATE_KEY',
    );
    expect(body("locales: ['hr'], collections: [articles], __proto__: { x: 1 }")).toEqual([
      'CONFIG_SOURCE_PROTO_KEY',
    ]);
    expect(codes('export default defineConfig({')).toEqual(['CONFIG_SOURCE_SYNTAX_ERROR']);
  });

  test('every problem has a position in the file and is reported under the configuration', () => {
    const { problems } = read(`${CORE}
${ARTICLES}
import { readFileSync } from 'node:fs';
export default defineConfig({
  locales: [process.env.LOCALE],
  collections: [articles, pages],
});
`);

    expect(problems.map(({ code, position }) => [code, position?.line, position?.column])).toEqual([
      ['CONFIG_SOURCE_UNEXPECTED_STATEMENT', 3, 1],
      ['CONFIG_SOURCE_NOT_A_LITERAL', 5, 13],
      ['CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION', 6, 27],
    ]);
    expect(new Set(problems.map((problem) => problem.collection))).toEqual(
      new Set(['(skelacms.config.ts)']),
    );
  });
});

describe('whether a file defines a collection', () => {
  test('a statement that is a call of defineCollection does', () => {
    expect(definesCollection("export const notes = defineCollection({ name: 'notes' });")).toBe(
      true,
    );
    expect(definesCollection('const notes = defineCollection({});')).toBe(true);
  });

  test('a file that only mentions the name does not', () => {
    expect(definesCollection('// defineCollection is called elsewhere')).toBe(false);
    expect(definesCollection("import { defineCollection } from '@skelacms/core';")).toBe(false);
    expect(definesCollection('function f() { return defineCollection({}); }')).toBe(false);
    expect(definesCollection('export const defineCollection = (d: object) => d;')).toBe(false);
    expect(definesCollection('export const notes = 1;')).toBe(false);
  });
});
