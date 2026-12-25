import { describe, expect, test } from 'vitest';

import { elementsOf, listAsText, unknownOf } from './enum-list-text.ts';

const OPTIONS = ['a', 'b', 'c'];

describe('the text a form keeps for a list of options (ADR 0184)', () => {
  test('is the elements in the order of the definition, whatever order they are given in', () => {
    expect(listAsText(['c', 'a'], OPTIONS)).toBe('["a","c"]');
    expect(listAsText(['a', 'c'], OPTIONS)).toBe('["a","c"]');
    expect(listAsText(['b', 'c', 'a'], OPTIONS)).toBe('["a","b","c"]');
  });

  test('is the empty text for no element: nothing checked is no value', () => {
    expect(listAsText([], OPTIONS)).toBe('');
  });

  test('names an element once', () => {
    expect(listAsText(['a', 'a', 'x', 'x'], OPTIONS)).toBe('["a","x"]');
  });

  test('keeps an element that is no option, after the options, in the order it was loaded', () => {
    expect(listAsText(['y', 'c', 'x', 'a'], OPTIONS)).toBe('["a","c","y","x"]');
    expect(unknownOf(['y', 'c', 'x', 'a', 'y'], OPTIONS)).toEqual(['y', 'x']);
    // Told the order of what is not known, it keeps that one.
    expect(listAsText(['x', 'y'], OPTIONS, ['y', 'x'])).toBe('["y","x"]');
    // And an unknown element that is not checked any more is left out.
    expect(listAsText(['a'], OPTIONS, ['y', 'x'])).toBe('["a"]');
  });

  test('is read back as its elements, and a text that is no list has none', () => {
    expect(elementsOf('["a","c"]')).toEqual(['a', 'c']);
    expect(elementsOf('')).toEqual([]);
    expect(elementsOf('a')).toEqual([]);
    expect(elementsOf('{"a":1}')).toEqual([]);
    expect(elementsOf('["a",5,null,["b"]]')).toEqual(['a']);
  });

  test('an option with a quote, a comma, a brace or a backslash is one element there and back', () => {
    const hostile = ['say "hi"', 'one,two', '{curly}', 'back\\slash', 'NULL', ''];
    expect(elementsOf(listAsText(hostile, hostile))).toEqual(hostile);
  });
});
