import { describe, expect, test } from 'vitest';

import { applyTextEdits } from './apply-text-edits.ts';

describe('applyTextEdits', () => {
  test('no edits give back the same text', () => {
    expect(applyTextEdits('abc', [])).toBe('abc');
  });

  test('an edit inserts, replaces or deletes, and everything else is kept', () => {
    expect(applyTextEdits('one  two\tthree', [{ start: 3, end: 3, newText: ',' }])).toBe(
      'one,  two\tthree',
    );
    expect(applyTextEdits('one two three', [{ start: 4, end: 7, newText: '2' }])).toBe(
      'one 2 three',
    );
    expect(applyTextEdits('one two three', [{ start: 3, end: 7, newText: '' }])).toBe('one three');
  });

  test('all offsets refer to the original text, in whatever order the edits come', () => {
    const edits = [
      { start: 8, end: 13, newText: 'THREE' },
      { start: 0, end: 3, newText: '1' },
      { start: 4, end: 7, newText: 'the second' },
    ];

    expect(applyTextEdits('one two three', edits)).toBe('1 the second THREE');
  });

  test('insertions at the same offset are applied in the order given', () => {
    const edits = [
      { start: 1, end: 1, newText: 'x' },
      { start: 1, end: 1, newText: 'y' },
    ];

    expect(applyTextEdits('ab', edits)).toBe('axyb');
  });

  test('an edit may touch the start and the end of the text', () => {
    const edits = [
      { start: 0, end: 0, newText: '<' },
      { start: 2, end: 2, newText: '>' },
    ];

    expect(applyTextEdits('ab', edits)).toBe('<ab>');
  });

  test('offsets count UTF-16 code units, as the compiler does', () => {
    // The emoji takes two code units.
    expect(applyTextEdits('😀b', [{ start: 2, end: 3, newText: 'c' }])).toBe('😀c');
  });

  test.each([
    [
      'overlap',
      [
        { start: 0, end: 4, newText: '' },
        { start: 3, end: 5, newText: '' },
      ],
    ],
    [
      'an insertion inside a replaced range',
      [
        { start: 0, end: 4, newText: '' },
        { start: 2, end: 2, newText: 'x' },
      ],
    ],
    ['an end behind the text', [{ start: 0, end: 99, newText: '' }]],
    ['an end before its start', [{ start: 3, end: 1, newText: '' }]],
    ['a negative offset', [{ start: -1, end: 1, newText: '' }]],
    ['an offset that is not a whole number', [{ start: 0.5, end: 1, newText: '' }]],
  ])('edits that cannot be applied are refused: %s', (_name, edits) => {
    expect(() => applyTextEdits('one two', edits)).toThrow(RangeError);
  });
});
