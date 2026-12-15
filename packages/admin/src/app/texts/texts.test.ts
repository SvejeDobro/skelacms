import { describe, expect, test } from 'vitest';

import { en } from './en.ts';
import { hr } from './hr.ts';
import { chooseLanguage, formatMoment, labelOf, plural, shownZone } from './texts.ts';

// The texts of the interface (plan repository, ADR 0138).

describe('a sentence with a number', () => {
  // Croatian has three forms. 21 goes with 1 and 22 with 2; 5 and 25 take the third.
  test.each([
    [1, 'Prikazan 1 dokument'],
    [2, 'Prikazana 2 dokumenta'],
    [5, 'Prikazano 5 dokumenata'],
    [21, 'Prikazan 21 dokument'],
    [22, 'Prikazana 22 dokumenta'],
    [25, 'Prikazano 25 dokumenata'],
    [0, 'Prikazano 0 dokumenata'],
    [11, 'Prikazano 11 dokumenata'],
    [12, 'Prikazano 12 dokumenata'],
  ])('in Croatian, %i is "%s"', (count, sentence) => {
    expect(plural('hr', hr.documentsShown, count)).toBe(sentence);
  });

  test.each([
    [1, '1 document shown'],
    [2, '2 documents shown'],
    [0, '0 documents shown'],
    [21, '21 documents shown'],
  ])('in English, %i is "%s"', (count, sentence) => {
    expect(plural('en', en.documentsShown, count)).toBe(sentence);
  });

  test('the number is written as the language writes numbers', () => {
    expect(plural('en', en.documentsShown, 1500)).toBe('1,500 documents shown');
    expect(plural('hr', hr.documentsShown, 1500)).toBe('Prikazano 1.500 dokumenata');
  });
});

describe('both languages', () => {
  const keys = (texts: object): string[] =>
    Object.entries(texts)
      .flatMap(([key, value]) =>
        typeof value === 'object' && value !== null && !('other' in value)
          ? Object.keys(value as object).map((inner) => `${key}.${inner}`)
          : [key],
      )
      .sort();

  test('have the same keys, and no text is empty', () => {
    expect(keys(hr)).toEqual(keys(en));
    for (const texts of [en, hr]) {
      for (const text of JSON.stringify(texts).match(/"[^"]*"(?=[,}])/g) ?? []) {
        expect(text).not.toBe('""');
      }
    }
  });
});

describe('the language of the interface', () => {
  test('is the preference, then the first language of the browser that we have, then English', () => {
    expect(chooseLanguage('hr', ['en-US'])).toBe('hr');
    expect(chooseLanguage(undefined, ['de-DE', 'hr-HR', 'en'])).toBe('hr');
    expect(chooseLanguage(undefined, ['HR'])).toBe('hr');
    expect(chooseLanguage(undefined, ['de-DE', 'fr'])).toBe('en');
    expect(chooseLanguage(undefined, [])).toBe('en');
  });
});

describe('a label from a definition', () => {
  test('is in the language of the interface, else in English, else the name', () => {
    expect(labelOf({ en: 'Articles', hr: 'Članci' }, 'hr', 'articles')).toBe('Članci');
    expect(labelOf({ en: 'Articles' }, 'hr', 'articles')).toBe('Articles');
    expect(labelOf({ hr: '' }, 'hr', 'articles')).toBe('articles');
    expect(labelOf(undefined, 'en', 'articles')).toBe('articles');
  });
});

describe('a moment', () => {
  test('is written as the language writes a date and a time, and nothing for what is no moment', () => {
    expect(formatMoment('en', '2026-12-14T09:30:00.000Z', 'UTC')).toMatch(/Dec 14, 2026/);
    expect(formatMoment('hr', '2026-12-14T09:30:00.000Z', 'UTC')).toMatch(/14\. pro 2026\./);
    expect(formatMoment('en', 'never', 'UTC')).toBe('');
  });

  // Plan repository, ADR 0152, 0163: the zone of the project, whatever the
  // zone of the browser. Half past eleven at night in UTC is the next day
  // in Zagreb and the same day in New York.
  test('is in the time zone of the project, never that of the browser', () => {
    const late = '2026-12-14T23:30:00.000Z';
    expect(formatMoment('en', late, 'Europe/Zagreb')).toBe('Dec 15, 2026, 12:30 AM');
    expect(formatMoment('en', late, 'America/New_York')).toBe('Dec 14, 2026, 6:30 PM');
    expect(formatMoment('en', late, 'UTC')).toBe('Dec 14, 2026, 11:30 PM');
    // Summer time is the zone's own rule: one hour more in July.
    expect(formatMoment('en', '2026-07-14T23:30:00.000Z', 'Europe/Zagreb')).toBe(
      'Jul 15, 2026, 1:30 AM',
    );
  });

  test('a zone the browser does not know is shown as UTC, and named so', () => {
    expect(shownZone('Europe/Zagreb')).toBe('Europe/Zagreb');
    expect(shownZone('Europe/Nowhere')).toBe('UTC');
    expect(formatMoment('en', '2026-12-14T23:30:00.000Z', 'Europe/Nowhere')).toBe(
      'Dec 14, 2026, 11:30 PM',
    );
  });
});
