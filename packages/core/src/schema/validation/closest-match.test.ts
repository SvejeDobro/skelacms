import { expect, test } from 'vitest';

import { closestMatch } from './closest-match.ts';

const options = ['id', 'type', 'label', 'required', 'localized', 'index', 'unique', 'maxLength'];

test.each([
  ['requried', 'required'],
  ['requird', 'required'],
  ['Required', 'required'],
  ['maxlength', 'maxLength'],
  ['localised', 'localized'],
  ['lable', 'label'],
  ['typ', 'type'],
  ['ID', 'id'],
  ['idx', 'index'],
])('"%s" is close to "%s"', (word, expected) => {
  expect(closestMatch(word, options)).toBe(expected);
});

test.each(['placeholder', 'colour', 'x', 'in', 'ID2'])('"%s" is close to nothing', (word) => {
  expect(closestMatch(word, options)).toBeUndefined();
});

test('with two candidates at the same distance, the first one is chosen', () => {
  expect(closestMatch('minn', ['mine', 'mint'])).toBe('mine');
});

test('no candidates, no match', () => {
  expect(closestMatch('required', [])).toBeUndefined();
});
