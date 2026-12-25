import { describe, expect, test } from 'vitest';

import { stored, storedAs } from './document-values.ts';
import { hasKind, isScalarValue } from './value-kind.ts';

describe('the kind of a value (ADR 0154)', () => {
  test('a value is of its kind as it stands: nothing is read as another kind', () => {
    expect(hasKind('text', '5')).toBe(true);
    expect(hasKind('number', 5)).toBe(true);
    expect(hasKind('number', '5')).toBe(false);
    expect(hasKind('text', 5)).toBe(false);
    expect(hasKind('boolean', true)).toBe(true);
    expect(hasKind('boolean', false)).toBe(true);
  });

  test.each([0, 1, 'true', 'false', '', null])(
    '%j is no boolean: nothing is read as one',
    (value) => {
      expect(hasKind('boolean', value)).toBe(false);
    },
  );

  test('true and false are neither text nor a number', () => {
    for (const value of [true, false]) {
      expect(hasKind('text', value)).toBe(false);
      expect(hasKind('number', value)).toBe(false);
    }
  });

  test.each([null, undefined, [], ['5'], [true], 5n, Symbol('5'), () => 5])(
    '%o is of no kind',
    (value) => {
      expect(hasKind('text', value)).toBe(false);
      expect(hasKind('number', value)).toBe(false);
      expect(hasKind('boolean', value)).toBe(false);
      expect(hasKind('object', value)).toBe(false);
      expect(isScalarValue(value)).toBe(false);
    },
  );

  test('an object is a plain object, and of no kind a column holds (ADR 0170)', () => {
    for (const value of [{}, { amount: '5', currency: 'EUR' }, Object.create(null) as object]) {
      expect(hasKind('object', value)).toBe(true);
      expect(hasKind('text', value)).toBe(false);
      expect(isScalarValue(value)).toBe(false);
    }
    // What only looks like one: a list, a date, an instance of a class, a text.
    class Price {
      readonly amount = '5';
    }
    for (const value of [[], new Date(0), new Price(), new Map(), '{}', 5]) {
      expect(hasKind('object', value)).toBe(false);
    }
  });
});

describe('what a row holds', () => {
  test('a value of the kind of its field is returned as it is, and no value is null', () => {
    expect(storedAs('number', 0)).toBe(0);
    expect(storedAs('text', '')).toBe('');
    expect(storedAs('boolean', false)).toBe(false);
    expect(storedAs('number', null)).toBeNull();
    expect(storedAs('text', undefined)).toBeNull();
  });

  test('a value of another kind is a fault of the program, never converted', () => {
    expect(() => storedAs('number', '5')).toThrow(TypeError);
    expect(() => storedAs('text', 5)).toThrow(TypeError);
    expect(() => storedAs('boolean', 0)).toThrow(TypeError);
    expect(() => storedAs('boolean', 'true')).toThrow(TypeError);
    expect(() => storedAs('number', true)).toThrow(TypeError);
    expect(() => storedAs('text', new Date(0))).toThrow(TypeError);
  });

  test('where the field is not at hand, a value of any kind is kept and anything else is a fault', () => {
    expect(stored(5)).toBe(5);
    expect(stored('5')).toBe('5');
    expect(stored(false)).toBe(false);
    expect(stored(null)).toBeNull();
    // A column of a list holds values a column could hold by itself (ADR 0181).
    expect(stored(['a', 'b'])).toEqual(['a', 'b']);
    expect(() => stored([['a']])).toThrow(TypeError);
    expect(() => stored([{}])).toThrow(TypeError);
    expect(() => stored(['a', null])).toThrow(TypeError);
    expect(() => stored({})).toThrow(TypeError);
  });
});
