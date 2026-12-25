// @vitest-environment jsdom
import type { AdminDocument, FieldDescriptionByType } from '@skelacms/sdk';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, test } from 'vitest';

import { changesOf, notSendable, sentOf, valuesOf } from '../screens/form-state.ts';
import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';

import type { PlacedProblem } from './form-part.ts';
import { jsonForm } from './json.tsx';
import { isBlank, jsonAsSent, jsonAsTyped, jsonNotSendable } from './json-text.ts';

afterEach(cleanup);

// The control of a json field (plan repository, ADR 0177, 0178): text that
// must parse, and numbers that must survive. The browser stops a save for
// those two things, by the function the server scans a body with, and
// leaves everything else to the server (ADR 0136).

const field = {
  name: 'payload',
  type: 'json',
  required: false,
  localized: false,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: false,
} satisfies FieldDescriptionByType['json'];

const TEXTS = { en, hr } as const;

function show(
  value: string,
  described: FieldDescriptionByType['json'] = field,
  language: 'en' | 'hr' = 'en',
  placed: readonly PlacedProblem[] = [],
  // An object, since `undefined` as an argument would mean "the default".
  form: { publicNote: string | undefined } = { publicNote: TEXTS[language].jsonPublishedWhole },
): string[] {
  const handed: string[] = [];
  render(
    <>
      {jsonForm.control({
        field: described,
        shared: {
          label: 'Payload',
          value,
          saved: value,
          onChange: (next) => handed.push(next),
          placed,
        },
        privateNote: en.privateField,
        publicNote: form.publicNote,
        locale: 'hr',
        timeZone: 'Europe/Zagreb',
        texts: TEXTS[language],
        language,
        label: (_text, name) => name,
        labelOfField: (name) => name,
      })}
    </>,
  );
  return handed;
}

const input = (): HTMLTextAreaElement => screen.getByRole<HTMLTextAreaElement>('textbox');
const description = (): string =>
  (input().getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');

describe('a number that must survive (ADR 0175, 0177)', () => {
  // The cases of the server, word for word: the same function judges them.
  test.each(['1e400', '9007199254740993', '1.0000000000000001', '0.30000000000000001'])(
    '%s is stopped in the browser, in an object, in a list and deep inside',
    (number) => {
      for (const typed of [`{"n": ${number}}`, `[${number}]`, `{"a": [1, {"b": ${number}}]}`]) {
        expect(jsonNotSendable(typed), typed).toEqual({ rule: 'jsonNumber', at: [] });
      }
    },
  );

  test.each(['-0', '1e2', '0.1', '0.10', '5.0', '9007199254740991', '1.5e-7'])(
    '%s is read back as it was written, and is sent',
    (number) => {
      expect(jsonNotSendable(`{"n": ${number}}`)).toBeUndefined();
      expect(jsonNotSendable(`[${number}]`)).toBeUndefined();
    },
  );

  test('a number inside a string is text, and is not judged', () => {
    expect(jsonNotSendable('{"n": "9007199254740993", "m": "1e400"}')).toBeUndefined();
    expect(jsonAsSent('{"n": "9007199254740993"}')).toEqual({ n: '9007199254740993' });
  });

  test('1e400 would have been sent as null: the parser of the browser makes it infinity', () => {
    // What the stop is for. Without it this is what a save would send.
    expect(JSON.stringify(JSON.parse('{"n": 1e400}'))).toBe('{"n":null}');
    expect(JSON.stringify(JSON.parse('[9007199254740993]'))).toBe('[9007199254740992]');
  });

  test('a text that is no JSON and holds such a number is answered about the number, as the server answers', () => {
    expect(jsonNotSendable('{"n": 1e400')).toEqual({ rule: 'jsonNumber', at: [] });
  });
});

describe('a text that must parse (ADR 0177)', () => {
  test.each([
    '{a: 1}',
    '{"a": 1,}',
    "{'a': 1}",
    '{',
    '[1, 2',
    '{"a": 1} {"b": 2}',
    'undefined',
    '{"a": NaN}',
  ])('%s is no JSON: stopped in the browser, never sent as a string', (typed) => {
    expect(jsonNotSendable(typed)).toEqual({ rule: 'jsonSyntax', at: [] });
  });

  test('what parses is sent as the value it parses to', () => {
    expect(jsonAsSent('{ "a": [1, "two", null, true] }')).toEqual({ a: [1, 'two', null, true] });
    expect(jsonAsSent('[]')).toEqual([]);
    expect(jsonAsSent('{}')).toEqual({});
  });

  test.each([
    ['5', 5],
    ['"text"', 'text'],
    ['true', true],
  ])(
    'what is JSON and no object or list (%s) is sent as it is: the server judges it',
    (typed, sent) => {
      expect(jsonNotSendable(typed)).toBeUndefined();
      expect(jsonAsSent(typed)).toBe(sent);
    },
  );

  test('the text null is no way to empty the field: it is sent as a text, which the server refuses', () => {
    expect(jsonNotSendable('null')).toBeUndefined();
    expect(jsonAsSent('null')).toBe('null');
  });

  test.each(['{"__proto__": 1}', '{"constructor": {}}', '{"a": {"prototype": 1}}'])(
    'the keys the server never takes (%s) are not judged here: no second copy of its rules (ADR 0136)',
    (typed) => {
      expect(jsonNotSendable(typed)).toBeUndefined();
      // And parsing one sets no prototype: it is an own key of the value.
      const sent = jsonAsSent(typed);
      expect(Object.getPrototypeOf(sent)).toBe(Object.prototype);
      expect(({} as Record<string, unknown>)['a']).toBeUndefined();
    },
  );

  test('a depth the field refuses is not judged here: 11 to 32 levels are sent, and the server answers at the field', () => {
    for (const depth of [11, 12, 32]) {
      expect(jsonNotSendable('['.repeat(depth) + ']'.repeat(depth)), String(depth)).toBeUndefined();
    }
  });

  test('a text nested deeper than any body may be is stopped at the field, by the scan the server runs (ADR 0179)', () => {
    // Sent, it would be refused at the body, at no field.
    for (const depth of [33, 34, 5000]) {
      expect(jsonNotSendable('['.repeat(depth) + ']'.repeat(depth)), String(depth)).toEqual({
        rule: 'jsonDepth',
        at: [],
      });
      expect(jsonNotSendable('{"a":'.repeat(depth) + '1' + '}'.repeat(depth))).toEqual({
        rule: 'jsonDepth',
        at: [],
      });
    }
    // Brackets inside a text are text.
    expect(jsonNotSendable(JSON.stringify({ a: '['.repeat(100) }))).toBeUndefined();
  });
});

describe('what the form keeps', () => {
  test('a stored value is written out with two spaces of indent', () => {
    expect(jsonAsTyped({ b: 1, a: [true, null] })).toBe(
      '{\n  "b": 1,\n  "a": [\n    true,\n    null\n  ]\n}',
    );
    expect(jsonAsTyped([])).toBe('[]');
    expect(jsonAsTyped({})).toBe('{}');
  });

  test('what is no object and no list is shown as no value', () => {
    for (const value of ['{"a":1}', 5, true, undefined, null]) expect(jsonAsTyped(value)).toBe('');
  });

  test('spaces alone are no value', () => {
    expect([' ', '\n\t ', ''].map(isBlank)).toEqual([true, true, true]);
    expect(isBlank(' {} ')).toBe(false);
    const handed = show('{}');
    fireEvent.change(input(), { target: { value: '  \n ' } });
    fireEvent.change(input(), { target: { value: ' [1] ' } });
    expect(handed).toEqual(['', ' [1] ']);
  });
});

describe('a value nobody touched (ADR 0058, 0177)', () => {
  const fields = [field, { ...field, name: 'internal', private: true }];
  const loaded = { id: 'x', payload: { b: 1, a: { d: [1, 2], c: null } }, internal: [3, 2, 1] };
  // The same value as `jsonb` gives it back: keys in another order.
  const answered = { id: 'x', payload: { a: { c: null, d: [1, 2] }, b: 1 }, internal: [3, 2, 1] };
  const asDocument = (value: object): AdminDocument => value as unknown as AdminDocument;

  test('is not a change, and is not sent', () => {
    const base = valuesOf(asDocument(loaded), fields);
    expect(changesOf(base, base)).toEqual({});
    expect(sentOf(changesOf(base, base), fields)).toEqual({});
  });

  test('after a save the form holds what the server answered, in the order of the server, and that is no change either', () => {
    // The form takes the answer as what it was loaded with and as what it shows (document.tsx).
    const base = valuesOf(asDocument(answered), fields);
    const shown = valuesOf(asDocument(answered), fields);
    expect(shown['payload']).toBe(jsonAsTyped(answered.payload));
    expect(shown['payload']).not.toBe(jsonAsTyped(loaded.payload));
    expect(changesOf(base, shown)).toEqual({});
  });

  test('a text retyped with other spaces is a change, and is sent as the value it parses to', () => {
    const base = valuesOf(asDocument(loaded), fields);
    const changes = changesOf(base, { ...base, payload: '{"b":1,"a":{"d":[1,2],"c":null}}' });
    expect(Object.keys(changes)).toEqual(['payload']);
    expect(sentOf(changes, fields)).toEqual({ payload: loaded.payload });
  });

  test('an emptied field is sent as null', () => {
    const base = valuesOf(asDocument(loaded), fields);
    expect(sentOf(changesOf(base, { ...base, internal: '' }), fields)).toEqual({ internal: null });
  });

  test('only a changed text is asked about: a stored value is never stopped', () => {
    const base = valuesOf(asDocument(loaded), fields);
    expect(notSendable(changesOf(base, base), fields)).toEqual([]);
    expect(notSendable(changesOf(base, { ...base, payload: '{"n": 1e400}' }), fields)).toEqual([
      { field: 'payload', rule: 'jsonNumber', at: [] },
    ]);
    expect(notSendable(changesOf(base, { ...base, internal: '[1,' }), fields)).toEqual([
      { field: 'internal', rule: 'jsonSyntax', at: [] },
    ]);
  });
});

describe('the control', () => {
  test('is a field of several lines, and says that everything in it is published', () => {
    show('{}');

    expect(input().tagName).toBe('TEXTAREA');
    expect(description()).toBe(`${en.jsonPublishedWhole} ${en.jsonHint}`);
    expect(description()).not.toContain(en.privateField);
  });

  test('of a private field says that it is for the editors only, and not that it is published', () => {
    show('{}', { ...field, private: true });

    expect(description()).toBe(`${en.privateField} ${en.jsonHint}`);
    expect(description()).not.toContain(en.jsonPublishedWhole);
  });

  // The sentence is the form's, chosen by the collection: the control says
  // the one it was handed, and none where it was handed none.
  test('says the sentence it was handed, and none of its own beside it', () => {
    show('{}', field, 'en', [], { publicNote: 'Said by the form of this test.' });

    expect(description()).toBe(`Said by the form of this test. ${en.jsonHint}`);
  });

  test('handed no sentence, it says the hint on the shape alone', () => {
    show('{}', field, 'en', [], { publicNote: undefined });

    expect(description()).toBe(en.jsonHint);
  });

  test('a private field says that it is private whatever it was handed for a public one', () => {
    show('{}', { ...field, private: true }, 'en', [], { publicNote: undefined });

    expect(description()).toBe(`${en.privateField} ${en.jsonHint}`);
  });

  test('says both in Croatian', () => {
    show('{}', field, 'hr');

    expect(description()).toBe(`${hr.jsonPublishedWhole} ${hr.jsonHint}`);
  });

  test('is not marked with the locale of the content: the text is in no language', () => {
    show('{"naslov": "Čaj"}', { ...field, localized: true });

    expect(input().getAttribute('lang')).toBeNull();
    expect(jsonForm.isLanguage).toBe(false);
  });

  test('shows markup as the text it is', () => {
    show('{"html": "<img src=x onerror=alert(1)>"}');

    expect(input().value).toBe('{"html": "<img src=x onerror=alert(1)>"}');
    expect(document.querySelector('img')).toBeNull();
  });

  test('every rule of the server for this type has a sentence of its own, in both languages', () => {
    for (const rule of ['type', 'forbiddenKey', 'invalidText', 'tooLarge', 'depth', 'number']) {
      const known = jsonForm.ruleOf(rule);
      expect(known, rule).toMatch(/^json/);
      for (const texts of [en, hr]) {
        expect(Object.hasOwn(texts.problems, known), known).toBe(true);
      }
    }
    expect(jsonForm.ruleOf('required')).toBe('required');
    // A rule named like a member of every object is no rule of ours.
    expect(jsonForm.ruleOf('constructor')).toBe('constructor');
  });
});
