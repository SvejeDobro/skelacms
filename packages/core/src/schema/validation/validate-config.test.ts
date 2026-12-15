import { describe, expect, test } from 'vitest';

import { articles } from '../../testing/collections/articles/collection.ts';
import config from '../../testing/skelacms.config.ts';
import { defineConfig } from '../project-config.ts';
import { validateConfig } from './validate-config.ts';

const valid = {
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [],
};

/** The problems as "path: CODE", which is what a test should match on. */
const problems = (input: unknown): string[] =>
  validateConfig(input).map(({ path, code }) => `${path}: ${code}`);

describe('a valid configuration', () => {
  test('has locales, a default locale that is one of them, and collections', () => {
    expect(validateConfig(valid)).toEqual([]);
    expect(validateConfig({ ...valid, locales: ['pt-BR', 'sr-Latn-RS', 'hr'] })).toEqual([]);
  });

  test('the configuration of this repository is one', () => {
    expect(validateConfig(config)).toEqual([]);
  });

  test('defineConfig returns its argument unchanged', () => {
    const input = {
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
      collections: [articles],
    } as const;

    expect(defineConfig(input)).toBe(input);
  });

  test('the types refuse a default locale that is not listed, and an empty list', () => {
    // @ts-expect-error "de" is not one of the locales
    defineConfig({ locales: ['hr', 'en'], defaultLocale: 'de', timeZone: 'UTC', collections: [] });
    // @ts-expect-error a project has at least one locale
    defineConfig({ locales: [], defaultLocale: 'hr', timeZone: 'UTC', collections: [] });
    // The value check says the same to a file that was not type checked.
    expect(problems({ ...valid, defaultLocale: 'de' })).toEqual([
      'defaultLocale: CONFIG_UNKNOWN_LOCALE',
    ]);
  });
});

describe('the shape', () => {
  test.each<[string, unknown]>([
    ['a string', 'hr'],
    ['a list', [valid]],
    ['null', null],
    ['undefined', undefined],
    ['an instance of a class', new Map()],
  ])('%s is not a configuration', (_name, input) => {
    expect(problems(input)).toEqual([': CONFIG_INVALID_OPTION_VALUE']);
  });

  test('every option that is missing is reported, not the first', () => {
    expect(problems({})).toEqual([
      'locales: CONFIG_MISSING_OPTION',
      'defaultLocale: CONFIG_MISSING_OPTION',
      'timeZone: CONFIG_MISSING_OPTION',
      'collections: CONFIG_MISSING_OPTION',
    ]);
  });

  test('an unknown key is an error, and the message names the options there are', () => {
    const found = validateConfig({ ...valid, locale: 'hr', drafts: true });

    expect(found.map(({ path, code }) => `${path}: ${code}`)).toEqual([
      'locale: CONFIG_UNKNOWN_OPTION',
      'drafts: CONFIG_UNKNOWN_OPTION',
    ]);
    expect(found[0]?.message).toContain(
      '"locales", "defaultLocale", "timeZone", "collections", "delivery"',
    );
  });

  test('a key a client could not have written safely is cut short and cleaned in the message', () => {
    const [problem] = validateConfig({ ...valid, ['x'.repeat(500) + '\n\x1b[31m']: 1 });

    expect(problem?.code).toBe('CONFIG_UNKNOWN_OPTION');
    expect(problem?.message.length).toBeLessThan(250);
    expect(problem?.message).not.toContain('\x1b');
  });

  test.each<[string, unknown]>([
    ['a string', 'hr'],
    ['an empty list', []],
    ['an object', { hr: true }],
    ['null', null],
  ])('locales as %s are refused', (_name, locales) => {
    expect(problems({ ...valid, locales })).toEqual(['locales: CONFIG_INVALID_OPTION_VALUE']);
  });

  test.each<[string, unknown]>([
    ['a number', 7],
    ['an empty string', ''],
    ['uppercase', 'HR'],
    ['an underscore', 'pt_BR'],
    ['a name of a collation', 'hr-x-icu"; drop table x; --'],
    ['a quote', 'hr"'],
    ['a space', 'hr '],
    ['a line break', 'hr\n'],
    ['one letter', 'h'],
    ['a part that is too long', 'hr-abcdefghi'],
    ['null', null],
  ])('a locale that is %s does not have the shape of a locale', (_name, locale) => {
    const found = validateConfig({ ...valid, locales: ['hr', locale] });

    expect(found.map(({ path, code }) => `${path}: ${code}`)).toEqual([
      'locales[1]: CONFIG_INVALID_LOCALE',
    ]);
    // The message does not repeat what was written.
    if (typeof locale === 'string' && locale.length > 3) {
      expect(found[0]?.message).not.toContain(locale);
    }
  });

  test('a locale listed twice is refused, and the default locale is then not judged', () => {
    expect(problems({ ...valid, locales: ['hr', 'en', 'hr'], defaultLocale: 'de' })).toEqual([
      'locales[2]: CONFIG_DUPLICATE_LOCALE',
    ]);
  });

  test('the default locale is one of the locales, exactly as written', () => {
    expect(problems({ ...valid, defaultLocale: 'de' })).toEqual([
      'defaultLocale: CONFIG_UNKNOWN_LOCALE',
    ]);
    expect(problems({ ...valid, defaultLocale: 'HR' })).toEqual([
      'defaultLocale: CONFIG_UNKNOWN_LOCALE',
    ]);
    expect(problems({ ...valid, defaultLocale: ['hr'] })).toEqual([
      'defaultLocale: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test('collections are a list; what is in it is the check of the collections', () => {
    expect(problems({ ...valid, collections: { articles } })).toEqual([
      'collections: CONFIG_INVALID_OPTION_VALUE',
    ]);
    expect(problems({ ...valid, collections: [{ nonsense: true }] })).toEqual([]);
  });
});

describe('no secret in the configuration (ADR 0093)', () => {
  const PASSWORD = 'hunter2-s3cret';

  test.each([
    'url',
    'databaseUrl',
    'DATABASE_ADMIN_URL',
    'password',
    'dbPassword',
    'secret',
    'sessionSecret',
    'token',
    'apiToken',
    'TOKEN',
    'credential',
    'awsCredentials',
  ])('the key "%s" is refused with the code for a secret, not as an unknown key', (key) => {
    const found = validateConfig({ ...valid, [key]: PASSWORD });

    expect(found.map(({ path, code }) => `${path}: ${code}`)).toEqual([
      `${key}: CONFIG_SECRET_IN_CONFIGURATION`,
    ]);
    expect(found[0]?.message).toContain('environment');
    expect(JSON.stringify(found)).not.toContain(PASSWORD);
  });

  test('such a key is found at any depth, also inside a list and under a key that is not known', () => {
    expect(
      problems({
        ...valid,
        delivery: { corsOrigins: ['https://shop.example'], auth: [{ token: PASSWORD }] },
      }),
    ).toEqual([
      'delivery.auth[0].token: CONFIG_SECRET_IN_CONFIGURATION',
      'delivery.auth: CONFIG_UNKNOWN_OPTION',
    ]);
  });

  test.each([
    `postgres://app:${PASSWORD}@db.example/shop`,
    `postgresql://app:${PASSWORD}@db.example/shop`,
    `POSTGRES://app:${PASSWORD}@db.example/shop`,
  ])('a connection string is refused wherever it stands, and is not repeated: %s', (value) => {
    const found = validateConfig({ ...valid, database: value, extra: { list: [value] } });

    expect(found.map(({ path, code }) => `${path}: ${code}`)).toEqual([
      'database: CONFIG_SECRET_IN_CONFIGURATION',
      'extra.list[0]: CONFIG_SECRET_IN_CONFIGURATION',
      'database: CONFIG_UNKNOWN_OPTION',
      'extra: CONFIG_UNKNOWN_OPTION',
    ]);
    expect(JSON.stringify(found)).not.toContain(PASSWORD);
    expect(JSON.stringify(found)).not.toContain('db.example');
  });

  test('the definitions are not searched: a field may be named "token"', () => {
    const collection = {
      name: 'sessions',
      fields: { token: { type: 'text' }, url: { type: 'text' } },
    };

    expect(problems({ ...valid, collections: [collection] })).toEqual([]);
  });

  test('a value that contains itself ends the search', () => {
    const loop: Record<string, unknown> = {};
    loop['again'] = loop;

    expect(problems({ ...valid, loop })).toEqual(['loop: CONFIG_UNKNOWN_OPTION']);
  });
});

describe('delivery.corsOrigins (ADR 0101)', () => {
  const withOrigins = (corsOrigins: unknown): unknown => ({ ...valid, delivery: { corsOrigins } });

  test.each([
    'https://shop.example',
    'https://www.shop.example:8443',
    'https://xn--aj-pla.example',
    'https://10.0.0.5',
    'https://[2001:db8::1]:8443',
    'http://localhost',
    'http://localhost:5173',
    'http://127.0.0.1:3000',
    'http://[::1]:5173',
  ])('%s is an origin', (origin) => {
    expect(validateConfig(withOrigins([origin]))).toEqual([]);
  });

  test('no list, an empty list and no "delivery" at all are valid: nothing is allowed', () => {
    expect(validateConfig({ ...valid, delivery: {} })).toEqual([]);
    expect(validateConfig(withOrigins([]))).toEqual([]);
    expect(validateConfig(valid)).toEqual([]);
  });

  test.each([
    '*',
    'https://*',
    'https://*.shop.example',
    'https://shop.example/',
    'https://shop.example/path',
    'https://shop.example?x=1',
    'https://Shop.Example',
    'HTTPS://shop.example',
    'shop.example',
    '//shop.example',
    'https://user@shop.example',
    'https://shop.example:443',
    'http://localhost:80',
    'https://shop.example:0',
    'https://shop.example:99999',
    'http://shop.example',
    'http://192.168.1.10:5173',
    'http://localhost.evil.example',
    'ftp://shop.example',
    'null',
    '',
    ' https://shop.example',
    'https://shop.example ',
    'https://shop.example,https://other.example',
    42,
    null,
    ['https://shop.example'],
    /shop/,
  ])('%j is not an origin', (origin) => {
    expect(problems(withOrigins(['https://ok.example', origin]))).toEqual([
      'delivery.corsOrigins[1]: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test('the message never repeats the entry', () => {
    const [problem] = validateConfig(withOrigins(['https://secret-marker.example/admin']));

    expect(problem?.message).not.toContain('secret-marker');
  });

  test('an origin listed twice is a problem at the second', () => {
    expect(
      problems(withOrigins(['https://a.example', 'https://b.example', 'https://a.example'])),
    ).toEqual(['delivery.corsOrigins[2]: CONFIG_INVALID_OPTION_VALUE']);
  });

  test.each([
    'https://shop.example',
    { 0: 'https://shop.example' },
    true,
    Array.from({ length: 101 }, (_, n) => `https://s${String(n)}.example`),
  ])('a value that is no list of at most 100 is refused: %j', (origins) => {
    expect(problems(withOrigins(origins))).toEqual([
      'delivery.corsOrigins: CONFIG_INVALID_OPTION_VALUE',
    ]);
  });

  test.each([[['https://shop.example']], ['x'], [null], [1]])(
    '"delivery" that is no object is refused: %j',
    (delivery) => {
      expect(problems({ ...valid, delivery })).toEqual(['delivery: CONFIG_INVALID_OPTION_VALUE']);
    },
  );

  test('an option of "delivery" that does not exist is a problem: nothing is ignored', () => {
    expect(
      problems({ ...valid, delivery: { corsOrigin: ['https://shop.example'], cors: '*' } }),
    ).toEqual([
      'delivery.corsOrigin: CONFIG_UNKNOWN_OPTION',
      'delivery.cors: CONFIG_UNKNOWN_OPTION',
    ]);
  });
});

describe('timeZone (ADR 0152, 0161)', () => {
  test.each(['UTC', 'Europe/Zagreb', 'America/Argentina/Buenos_Aires'])(
    '%s is accepted',
    (timeZone) => {
      expect(validateConfig({ ...valid, timeZone })).toEqual([]);
    },
  );

  test('is required, and the message shows how it is written', () => {
    const found = validateConfig({
      locales: valid.locales,
      defaultLocale: valid.defaultLocale,
      collections: valid.collections,
    });
    expect(found.map(({ path, code }) => `${path}: ${code}`)).toEqual([
      'timeZone: CONFIG_MISSING_OPTION',
    ]);
    expect(found[0]?.message).toContain("timeZone: 'Europe/Zagreb'");
  });

  test.each([
    'CET',
    '+01:00',
    'Etc/GMT+1',
    'US/Eastern',
    'europe/zagreb',
    'Europe/Nowhere',
    '',
    1,
    null,
    ['Europe/Zagreb'],
  ])('%j is refused with its own code', (timeZone) => {
    expect(problems({ ...valid, timeZone })).toEqual(['timeZone: CONFIG_INVALID_TIME_ZONE']);
  });

  test('the message does not repeat what was written', () => {
    const [problem] = validateConfig({ ...valid, timeZone: "Europe/Zagreb'; drop schema cms" });
    expect(problem?.code).toBe('CONFIG_INVALID_TIME_ZONE');
    expect(problem?.message).not.toContain('drop');
  });
});
