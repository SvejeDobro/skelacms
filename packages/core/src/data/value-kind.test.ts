import { describe, expect, test } from 'vitest';

import { stored, storedAs } from './document-values.ts';
import { hasKind } from './value-kind.ts';

describe('the kind of a value (ADR 0154)', () => {
  test('a value is of its kind as it stands: nothing is read as another kind', () => {
    expect(hasKind('text', '5')).toBe(true);
    expect(hasKind('number', 5)).toBe(true);
    expect(hasKind('number', '5')).toBe(false);
    expect(hasKind('text', 5)).toBe(false);
  });

  test.each([null, undefined, true, {}, [], ['5'], 5n, Symbol('5'), () => 5])(
    '%o is of no kind',
    (value) => {
      expect(hasKind('text', value)).toBe(false);
      expect(hasKind('number', value)).toBe(false);
    },
  );
});

describe('what a row holds', () => {
  test('a value of the kind of its field is returned as it is, and no value is null', () => {
    expect(storedAs('number', 0)).toBe(0);
    expect(storedAs('text', '')).toBe('');
    expect(storedAs('number', null)).toBeNull();
    expect(storedAs('text', undefined)).toBeNull();
  });

  test('a value of another kind is a fault of the program, never converted', () => {
    expect(() => storedAs('number', '5')).toThrow(TypeError);
    expect(() => storedAs('text', 5)).toThrow(TypeError);
    expect(() => storedAs('text', new Date(0))).toThrow(TypeError);
  });

  test('where the field is not at hand, a value of any kind is kept and anything else is a fault', () => {
    expect(stored(5)).toBe(5);
    expect(stored('5')).toBe('5');
    expect(stored(null)).toBeNull();
    expect(() => stored(true)).toThrow(TypeError);
    expect(() => stored({})).toThrow(TypeError);
  });
});
