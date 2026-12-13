import { createHash } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { articles } from '../testing/collections/articles/collection.ts';
import type { CollectionDefinition } from './collection-definition.ts';
import { hashDefinition, serializeDefinition } from './hash-definition.ts';

/** Serializes any value as if it were a definition. The function does not look at the type. */
function serialized(value: unknown): string {
  return serializeDefinition(value as CollectionDefinition);
}

describe('serialization version 1 (ADR 0041)', () => {
  test('objects, arrays and scalars are written without any whitespace', () => {
    expect(serialized({ a: 'x', b: [1, true, false, null], c: { d: -1.5 } })).toBe(
      '{"a":"x","b":[1,true,false,null],"c":{"d":-1.5}}',
    );
  });

  test('keys stay in the order in which they are written', () => {
    expect(serialized({ title: 1, body: 2 })).toBe('{"title":1,"body":2}');
    expect(serialized({ body: 2, title: 1 })).toBe('{"body":2,"title":1}');
  });

  test('only the quote, the backslash and control characters are escaped in a string', () => {
    expect(serialized(['"', '\\', '\b\f\n\r\t', '\u0001\u001f', 'čć€\u2028/'])).toBe(
      '["\\"","\\\\","\\b\\f\\n\\r\\t","\\u0001\\u001f","čć€\u2028/"]',
    );
  });

  test('a lone surrogate is written as an escape', () => {
    expect(serialized(['\ud83d'])).toBe('["\\ud83d"]');
  });

  test('a string is not normalized', () => {
    // "č" as one code point and as "c" with a combining caron are different strings.
    expect(serialized(['\u010d'])).not.toBe(serialized(['c\u030c']));
  });

  test('a number is written in its shortest form, and -0 as 0', () => {
    expect(serialized([1.0, 0.1, 1e21, 1e-7, -0, 100])).toBe('[1,0.1,1e+21,1e-7,0,100]');
  });

  test('an option set to undefined is an absent option', () => {
    expect(serialized({ a: 1, b: undefined })).toBe(serialized({ a: 1 }));
  });

  test('for a valid definition the result is what JSON.stringify gives', () => {
    expect(serializeDefinition(articles)).toBe(JSON.stringify(articles));
  });

  test.each([
    ['NaN', { a: Number.NaN }],
    ['an infinity', { a: Number.POSITIVE_INFINITY }],
    ['a function', { a: () => 1 }],
    ['a bigint', { a: 1n }],
    ['undefined in a list', { a: [undefined] }],
    ['an object that is not plain', { a: new Date(0) }],
  ])('%s cannot be serialized, and is never silently dropped', (_name, value) => {
    expect(() => serialized(value)).toThrow(TypeError);
  });
});

describe('hashDefinition', () => {
  test('the hash is SHA-256 of the UTF-8 bytes, with the version and the algorithm in front', () => {
    const expected = createHash('sha256').update(Buffer.from(JSON.stringify(articles), 'utf8'));

    expect(hashDefinition(articles)).toBe(`v1:sha256:${expected.digest('hex')}`);
    expect(hashDefinition(articles)).toMatch(/^v1:sha256:[0-9a-f]{64}$/);
  });

  test('the hash of the articles collection is pinned', () => {
    // If this fails, the serialization changed and every existing lockfile
    // is out of date. That needs a new serialization version (ADR 0041),
    // not a new value here. Only a change to the collection itself is a
    // reason to update the value.
    expect(hashDefinition(articles)).toBe(
      'v1:sha256:762ae4b366bfce81811f397d6dd5e23171978b6d5874f2f3862bb603710afc25',
    );
  });

  test('any change to the definition changes the hash', () => {
    const renamed = { ...articles, name: 'posts' };
    const reordered = {
      ...articles,
      fields: Object.fromEntries(Object.entries(articles.fields).reverse()),
    };

    expect(hashDefinition(renamed)).not.toBe(hashDefinition(articles));
    expect(hashDefinition(reordered as unknown as CollectionDefinition)).not.toBe(
      hashDefinition(articles),
    );
  });

  test('the same definition written again has the same hash', () => {
    const copy = JSON.parse(JSON.stringify(articles)) as CollectionDefinition;

    expect(hashDefinition(copy)).toBe(hashDefinition(articles));
  });
});
