import { describe, expect, test } from 'vitest';

import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { FieldDefinitions, JsonField } from '../../schema/field-definition.ts';
import { MAX_JSON_BYTES } from '../../schema/field-rules.ts';
import { validateCollections } from '../../schema/validation/validate-collections.ts';
import { jsonBytes, jsonFault, jsonFromText, jsonText } from '../json-value.ts';
import { checkPublish } from '../publishing/check-publish.ts';
import { checkQuery } from '../reads/check-query.ts';
import { describeProject } from '../reads/describe-project.ts';
import { hasKind } from '../value-kind.ts';
import { checkWrite } from '../writes/check-write.ts';
import { columnsOf, columnsOfField, fieldValue } from '../writes/written-document.ts';

// A json field through the generic code of the core, without a database
// (plan repository, ADR 0151, 0174). What the database does with it is in
// json.integration.test.ts.

const NUL = String.fromCharCode(0);
const LONE_SURROGATE = String.fromCharCode(0xd800);
/** A value that must never be seen in a problem. */
const MARKER = 'MARKER-4c1e';

const PAYLOAD: JsonField = { id: 'fld_dataaaaa', type: 'json' };
const SMALL: JsonField = { id: 'fld_tinyaaaa', type: 'json', maxBytes: 64 };

function collection(fields: FieldDefinitions, more: Partial<CollectionDefinition> = {}) {
  return {
    schemaVersion: 1,
    id: 'col_evtaaaaa',
    name: 'events',
    labels: { singular: { en: 'Event' }, plural: { en: 'Events' } },
    drafts: true,
    fields,
    ...more,
  } satisfies CollectionDefinition;
}

const TITLE = { id: 'fld_nameaaaa', type: 'text', maxLength: 100 } as const;
const events = collection({ title: TITLE, payload: PAYLOAD, small: SMALL });

const configProblems = (fields: FieldDefinitions, more: Partial<CollectionDefinition> = {}) =>
  validateCollections([collection(fields, more)], { locales: ['hr', 'en'] }).map(
    (problem) => `${problem.path}: ${problem.code}`,
  );
/** A definition as a file may write it: with what the type does not allow. */
const written = (options: Record<string, unknown>): JsonField => ({ ...PAYLOAD, ...options });

const check = (input: unknown, operation: 'create' | 'update' = 'update') =>
  checkWrite({ collection: events, operation, locale: 'hr', defaultLocale: 'hr', input });
/** The problems of a write, as the path and the rule of each. */
const problems = (input: unknown): unknown[] => {
  const result = check(input);
  return result.ok ? [] : result.problems.map((problem) => [problem.fieldPath, problem.rule]);
};
const ruleOf = (payload: unknown): unknown => {
  const found = problems({ payload });
  expect(found.length).toBeLessThanOrEqual(1);
  return (found[0] as [unknown, unknown] | undefined)?.[1];
};

/** A value nested to a depth: lists inside lists, or objects inside objects, with something at the bottom. */
function nested(depth: number, as: 'list' | 'object', bottom: unknown = 1): unknown {
  let value: unknown = bottom;
  for (let level = 0; level < depth; level += 1) value = as === 'list' ? [value] : { a: value };
  return value;
}

describe('the definition of a json field (ADR 0151, 0174)', () => {
  test('with a limit of its own or without, private or localized, is a valid field', () => {
    expect(
      configProblems({
        payload: PAYLOAD,
        small: SMALL,
        whole: { ...PAYLOAD, id: 'fld_fuseaaaa', maxBytes: MAX_JSON_BYTES, required: true },
        one: { ...PAYLOAD, id: 'fld_unitaaaa', maxBytes: 1 },
        secret: { ...PAYLOAD, id: 'fld_secretaa', private: true, localized: true },
        // `index: false` asks for nothing.
        plain: { ...PAYLOAD, id: 'fld_bareaaaa', index: false },
      }),
    ).toEqual([]);
  });

  test.each([0, -1, 1.5, MAX_JSON_BYTES + 1, 1_000_000])(
    'a limit of %s bytes is refused: a definition lowers the limit and never raises it',
    (maxBytes) => {
      expect(configProblems({ payload: { ...PAYLOAD, maxBytes } })).toEqual([
        'fields.payload.maxBytes: CONFIG_INVALID_LIMIT',
      ]);
    },
  );

  test.each([
    ['an index', { index: true }, 'fields.payload.index: CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    ['unique', { unique: true }, 'fields.payload.unique: CONFIG_OPTION_NOT_FOR_FIELD_TYPE'],
    [
      'unique by locale',
      { unique: { scope: ['locale'] }, localized: true },
      'fields.payload.unique: CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
    ],
  ])('%s is refused: nothing is compared with the value', (_what, options, expected) => {
    expect(configProblems({ payload: written(options) })).toEqual([expected]);
  });

  test.each([{ default: {} }, { default: [] }, { default: null }, { defaultFrom: 'now' }])(
    'a default (%j) is no option of the type',
    (options) => {
      const found = configProblems({ payload: written(options) });
      expect(found).toHaveLength(1);
      expect(found[0]).toMatch(/^fields\.payload\.default/);
    },
  );

  test('it is no title, no source of a slug, no key of a sort, and in no unique or index of the collection', () => {
    expect(
      configProblems(
        { title: TITLE, payload: { ...PAYLOAD, required: 'always' } },
        { titleField: 'payload' },
      ),
    ).toEqual(['titleField: CONFIG_TITLE_FIELD_TYPE']);
    expect(
      configProblems({
        payload: PAYLOAD,
        slug: { id: 'fld_pathaaaa', type: 'slug', from: 'payload' },
      }),
    ).toEqual(['fields.slug.from: CONFIG_SLUG_SOURCE_NOT_TEXT']);
    expect(
      configProblems(
        { title: TITLE, payload: PAYLOAD },
        { defaultSort: [{ field: 'payload', direction: 'asc' }] },
      ),
    ).toEqual(['defaultSort[0].field: CONFIG_DEFAULT_SORT_NOT_SORTABLE']);
    expect(
      configProblems(
        { title: TITLE, payload: PAYLOAD },
        { unique: [{ fields: ['title', 'payload'] }] },
      ),
    ).toHaveLength(1);
    expect(
      configProblems(
        { title: TITLE, payload: PAYLOAD },
        { indexes: [{ fields: ['title', 'payload'] }] },
      ),
    ).toHaveLength(1);
  });

  test('every other type can still be a title', () => {
    expect(
      configProblems(
        { title: { ...TITLE, required: 'always' }, payload: PAYLOAD },
        { titleField: 'title' },
      ),
    ).toEqual([]);
  });
});

describe('the top of the value: the kind json (ADR 0174)', () => {
  test.each([{}, [], { a: 1 }, [1, 'two', null], [[]], { a: { b: [] } }])(
    '%j is a value, and an empty one is a value too',
    (value) => {
      expect(hasKind('json', value)).toBe(true);
      expect(ruleOf(value)).toBeUndefined();
    },
  );

  test.each(['{"a":1}', '[]', 'text', 5, 0, true, false])(
    '%j is refused by the rule type: nothing is converted, and a text that holds JSON is a text',
    (value) => {
      expect(problems({ payload: value })).toEqual([[['payload'], 'type']]);
    },
  );

  test('an instance of a class, a date and a map are no JSON at the top', () => {
    class Point {
      x = 1;
    }
    for (const value of [new Point(), new Date(0), new Map([['a', 1]]), new Set([1])]) {
      expect(hasKind('json', value)).toBe(false);
      expect(ruleOf(value)).toBe('type');
    }
  });

  test('null clears, and {} and [] satisfy required: they are values', () => {
    const required = collection({ payload: { ...PAYLOAD, required: 'always' } });
    const of = (payload: unknown) =>
      checkWrite({
        collection: required,
        operation: 'create',
        locale: 'hr',
        defaultLocale: 'hr',
        input: { payload },
      });
    expect(of({})).toMatchObject({ ok: true });
    expect(of([])).toMatchObject({ ok: true });
    expect(of(null)).toMatchObject({ ok: false, problems: [{ rule: 'required' }] });
    expect(check({ payload: null })).toEqual({ ok: true, values: new Map([['payload', null]]) });
  });

  test('a value that passes is handed on as it came: nothing is copied, cleaned or reordered', () => {
    const payload = { b: [1, { c: null }], a: 'x' };
    const result = check({ payload });
    expect(result.ok && result.values.get('payload')).toBe(payload);
  });
});

describe('the three keys, at every depth (ADR 0151, 0174)', () => {
  // Built from JSON text: an object literal with `__proto__` sets the prototype and has no such key.
  const withKey = (key: string): unknown => JSON.parse(`{"${key}": 1}`);

  test.each(['__proto__', 'constructor', 'prototype'])(
    '%s is refused at the top, deep in objects, inside a list and inside a list of lists',
    (key) => {
      for (const value of [
        withKey(key),
        nested(8, 'object', withKey(key)),
        [1, 2, withKey(key)],
        [[['x', withKey(key)]]],
        { a: [{ b: [withKey(key)] }] },
      ]) {
        expect(problems({ payload: value })).toEqual([[['payload'], 'forbiddenKey']]);
      }
    },
  );

  test('a key that only holds one of the three names is a key like any other', () => {
    expect(ruleOf({ proto: 1, constructors: 2, prototype_: 3, __proto: 4 })).toBeUndefined();
  });

  test('the three as values are text', () => {
    expect(ruleOf({ a: '__proto__', b: ['constructor', 'prototype'] })).toBeUndefined();
  });

  test('a list that holds undefined does not end the walk before the key behind it', () => {
    // undefined is no JSON, which is another rule; the key is the first that is reported.
    expect(ruleOf([withKey('constructor'), undefined])).toBe('forbiddenKey');
    expect(ruleOf([undefined, withKey('constructor')])).toBe('forbiddenKey');
  });

  test('the walk for the keys has no recursion: a value 100 000 deep is answered', () => {
    expect(ruleOf(nested(100_000, 'list', withKey('prototype')))).toBe('forbiddenKey');
    expect(ruleOf(nested(100_000, 'object', withKey('prototype')))).toBe('forbiddenKey');
  });
});

describe('the depth: the top is 1, and 10 is the deepest (ADR 0174)', () => {
  test.each(['list', 'object'] as const)('of %ss: 10 is accepted and 11 is refused', (as) => {
    expect(ruleOf(nested(10, as))).toBeUndefined();
    expect(ruleOf(nested(11, as))).toBe('depth');
  });

  test('{"a":{"b":1}} has the depth 2', () => {
    // Eight more levels around it are the limit, and nine are past it.
    expect(ruleOf(nested(8, 'list', { a: { b: 1 } }))).toBeUndefined();
    expect(ruleOf(nested(9, 'list', { a: { b: 1 } }))).toBe('depth');
  });

  test('an empty list or object counts as a level', () => {
    expect(ruleOf(nested(9, 'object', []))).toBeUndefined();
    expect(ruleOf(nested(10, 'object', []))).toBe('depth');
    expect(ruleOf(nested(10, 'list', {}))).toBe('depth');
  });

  test('a scalar at the bottom is no level', () => {
    expect(ruleOf(nested(10, 'list', 'text'))).toBeUndefined();
  });

  test('a value 100 000 deep is refused without the depth of the stack being the depth of the value', () => {
    expect(ruleOf(nested(100_000, 'list'))).toBe('depth');
    expect(ruleOf(nested(100_000, 'object'))).toBe('depth');
  });

  test('the walk never goes below the level it refuses', () => {
    let read = 0;
    const trap = {
      get deeper() {
        read += 1;
        return 1;
      },
    };
    expect(jsonFault(nested(10, 'list', trap) as unknown[], MAX_JSON_BYTES)).toBe('depth');
    expect(read).toBe(0);
  });
});

describe('a string or a key that is no text, at every depth (ADR 0174)', () => {
  test.each([
    ['a NUL in a value at the top', { a: `x${NUL}y` }],
    ['a NUL as a key at the top', { [NUL]: 1 }],
    ['a NUL in a key at the depth 5', nested(4, 'object', { [`k${NUL}`]: 1 })],
    ['a NUL in a value at the depth 5', nested(4, 'list', [NUL])],
    ['a lone surrogate as a value at the depth 5', nested(4, 'object', { a: LONE_SURROGATE })],
    ['a lone surrogate in a key at the depth 5', nested(4, 'list', { [`a${LONE_SURROGATE}`]: 1 })],
    ['a lone surrogate in a list of a list', [[`${LONE_SURROGATE}x`]]],
    ['the second half of a pair alone', { a: String.fromCharCode(0xdc00) }],
  ])('%s is refused by the rule invalidText, at the field', (_what, value) => {
    expect(problems({ payload: value })).toEqual([[['payload'], 'invalidText']]);
  });

  test('a whole pair, an emoji and every other control character are text', () => {
    const controls = String.fromCharCode(1, 9, 10, 31);
    const pair = String.fromCharCode(0xd83d, 0xde00);
    expect(ruleOf({ '😀': '😀', a: `č${controls}`, b: [pair] })).toBeUndefined();
  });
});

describe('a number that is not finite, or a whole number outside the safe range (ADR 0151, 0174)', () => {
  test.each([
    Infinity,
    -Infinity,
    NaN,
    2 ** 53,
    -(2 ** 53),
    1e21,
    1.5e300,
    Number('9007199254740993'),
  ])('%s is refused by the rule number, at the top and deep inside', (number) => {
    expect(problems({ payload: [number] })).toEqual([[['payload'], 'number']]);
    expect(ruleOf(nested(9, 'object', { n: number }))).toBe('number');
  });

  test.each([0, -0, 1, -1, 0.1, 1.5, 2 ** 53 - 1, -(2 ** 53 - 1), 1e-300, 5e-324])(
    '%s is a number of a json value',
    (number) => {
      expect(ruleOf({ n: number, list: [number] })).toBeUndefined();
    },
  );
});

describe('what is no JSON inside the value (a hook or a script hands the data layer anything)', () => {
  class Point {
    x = 1;
  }
  // A list with places nothing was put in: [ , , 3].
  const withHole: unknown[] = [];
  withHole[2] = 3;
  test.each([
    ['undefined in a list', [undefined]],
    ['undefined under a key', { a: undefined }],
    ['a hole in a list', withHole],
    ['a bigint', { a: 10n }],
    ['a function', { a: () => 1 }],
    ['a symbol', [Symbol('a')]],
    ['a date', { at: new Date(0) }],
    ['a map', [new Map()]],
    ['an instance of a class', { p: new Point() }],
    ['an object that says what its JSON is', { a: { toJSON: () => 'other' } }],
    ['a key that is a symbol', { a: { [Symbol('k')]: 1 } }],
  ])('%s is refused by the rule type, and nothing is written out', (_what, value) => {
    expect(problems({ payload: value })).toEqual([[['payload'], 'type']]);
  });
});

describe('a value that holds itself, or one object in many places (a hook or a script hands the data layer anything)', () => {
  /** The answer, and that it came at once: the walks neither spin nor multiply. */
  const answered = (value: unknown, field = 'payload'): unknown[] => {
    const start = performance.now();
    const found = problems({ [field]: value });
    expect(performance.now() - start).toBeLessThan(1000);
    return found;
  };

  test('an object that is its own member is refused, and the walk ends', () => {
    const a: Record<string, unknown> = {};
    a['self'] = a;
    expect(answered(a)).toEqual([[['payload'], 'depth']]);
  });

  test('an object that is two of its own members is refused: the walk does not double at every level', () => {
    const a: Record<string, unknown> = {};
    a['x'] = a;
    a['y'] = a;
    expect(answered(a)).toEqual([[['payload'], 'depth']]);
    // With ten such members the walk would have ten to the tenth nodes: it stops at the count.
    const wide: Record<string, unknown> = {};
    for (const key of 'abcdefghij') wide[key] = wide;
    expect(answered(wide)).toEqual([[['payload'], 'tooLarge']]);
  });

  test('a list that holds itself is refused', () => {
    const list: unknown[] = [1];
    list.push(list);
    expect(answered(list)).toEqual([[['payload'], 'depth']]);
    const twice: unknown[] = [];
    twice.push(twice, twice);
    expect(answered(twice)).toEqual([[['payload'], 'depth']]);
  });

  test('a cycle through several objects, and one behind a list, is refused', () => {
    const a: Record<string, unknown> = {};
    const b: Record<string, unknown> = { back: [a] };
    a['on'] = b;
    expect(answered(a)).toEqual([[['payload'], 'depth']]);
    expect(answered([{ in: a }])).toEqual([[['payload'], 'depth']]);
  });

  test('a key that is never accepted is found in a value that holds itself, and behind an object seen before', () => {
    const a: Record<string, unknown> = {};
    a['self'] = a;
    a['x'] = a;
    a['deep'] = [JSON.parse('{"constructor": 1}')];
    expect(answered(a)).toEqual([[['payload'], 'forbiddenKey']]);
  });

  test('one object in a thousand places at each of ten levels is too large, unread: a thousand to the tenth nodes are never walked or written out', () => {
    let level: unknown = { v: 1 };
    for (let depth = 0; depth < 9; depth += 1) {
      const shared = level;
      level = Array.from({ length: 1000 }, () => shared);
    }
    expect(answered(level)).toEqual([[['payload'], 'tooLarge']]);
    expect(answered(level, 'small')).toEqual([[['small'], 'tooLarge']]);
    // The same with a key that is never accepted at the bottom: found, each object read once.
    let keyed: unknown = JSON.parse('{"prototype": 1}');
    for (let depth = 0; depth < 9; depth += 1) {
      const shared = keyed;
      keyed = Array.from({ length: 1000 }, () => shared);
    }
    expect(answered(keyed)).toEqual([[['payload'], 'forbiddenKey']]);
  });

  test('a list of a billion places with nothing in them is refused by its length', () => {
    const sparse: unknown[] = [];
    sparse[999_999_999] = 1;
    expect(answered(sparse)).toEqual([[['payload'], 'tooLarge']]);
    expect(answered({ a: [sparse] })).toEqual([[['payload'], 'tooLarge']]);
  });

  test('one object in several places, with no cycle and within the limits, is a value: it is written out once for each place', () => {
    const shared = { tag: 'x', list: [1, 2] };
    const value = { first: shared, second: shared, all: [shared, shared, [shared]] };
    const result = check({ payload: value });
    expect(result.ok && result.values.get('payload')).toBe(value);
    expect(jsonText(value)).toBe(
      '{"first":{"tag":"x","list":[1,2]},"second":{"tag":"x","list":[1,2]},"all":[{"tag":"x","list":[1,2]},{"tag":"x","list":[1,2]},[{"tag":"x","list":[1,2]}]]}',
    );
    // And a hundred places of one small object, well within 65 536 bytes.
    expect(answered(Array.from({ length: 100 }, () => shared))).toEqual([]);
  });

  test('a value of exactly as many nodes as its field has bytes is still measured, not refused by the count', () => {
    // [1,1,…] of 31 ones is 32 nodes and 63 bytes; the field takes 64.
    expect(
      jsonFault(
        Array.from({ length: 31 }, () => 1),
        64,
      ),
    ).toBeUndefined();
    expect(
      jsonFault(
        Array.from({ length: 63 }, () => 1),
        64,
      ),
    ).toBeUndefined();
    expect(
      jsonFault(
        Array.from({ length: 64 }, () => 1),
        64,
      ),
    ).toBe('tooLarge');
  });

  test('when the walk stops at the count it says the size, whatever else the value breaks', () => {
    // The order of the rules holds for a value that is walked whole (ADR 0174).
    const many = Array.from({ length: 70_000 }, () => Infinity);
    expect(answered(many)).toEqual([[['payload'], 'tooLarge']]);
  });
});

describe('the size: the UTF-8 bytes of the JSON text without spaces (ADR 0174)', () => {
  /** A value whose JSON text has exactly this many bytes: {"a":"…"} is 8 bytes around the text. */
  const ofBytes = (bytes: number, unit = 'x'): { a: string } => {
    const each = Buffer.byteLength(unit, 'utf8');
    const value = { a: unit.repeat(Math.floor((bytes - 8) / each)) };
    return { a: value.a + 'x'.repeat(bytes - jsonBytes(jsonText(value))) };
  };

  test('the limit of every field is 65 536 bytes: exactly at it is accepted, one byte over is refused', () => {
    expect(jsonBytes(jsonText(ofBytes(MAX_JSON_BYTES)))).toBe(65_536);
    expect(ruleOf(ofBytes(MAX_JSON_BYTES))).toBeUndefined();
    expect(problems({ payload: ofBytes(MAX_JSON_BYTES + 1) })).toEqual([[['payload'], 'tooLarge']]);
  });

  test.each([
    ['letters of one byte', 'x'],
    ['letters of two bytes', 'č'],
    ['signs of three bytes', '€'],
    ['an emoji of four bytes, two code units', '😀'],
  ])(
    'a field with maxBytes 64, with %s: 64 bytes are accepted and 65 are refused',
    (_what, unit) => {
      const at = ofBytes(64, unit);
      const over = ofBytes(65, unit);
      expect([jsonBytes(jsonText(at)), jsonBytes(jsonText(over))]).toEqual([64, 65]);
      expect(problems({ small: at })).toEqual([]);
      expect(problems({ small: over })).toEqual([[['small'], 'tooLarge']]);
    },
  );

  test('characters are not what is counted: 28 letters of two bytes fit, and 29 do not', () => {
    // {"a":"…"} with 28 times "č" is 8 + 56 = 64 bytes, and 36 characters.
    expect(problems({ small: { a: 'č'.repeat(28) } })).toEqual([]);
    expect(problems({ small: { a: 'č'.repeat(29) } })).toEqual([[['small'], 'tooLarge']]);
    expect(JSON.stringify({ a: 'č'.repeat(29) }).length).toBeLessThan(64);
  });

  test('an escape counts as it is written back: a line break is two bytes, a quote is two', () => {
    expect(jsonBytes(jsonText({ a: '\n' }))).toBe(10);
    expect(jsonBytes(jsonText({ a: '"' }))).toBe(10);
    expect(problems({ small: { a: '\n'.repeat(28) } })).toEqual([]);
    expect(problems({ small: { a: '\n'.repeat(29) } })).toEqual([[['small'], 'tooLarge']]);
  });

  test('a list is measured the same way: its commas and brackets count', () => {
    // [1,1,…] with 32 ones is 65 bytes; with 31 it is 63.
    expect(problems({ small: Array.from({ length: 31 }, () => 1) })).toEqual([]);
    expect(problems({ small: Array.from({ length: 32 }, () => 1) })).toEqual([
      [['small'], 'tooLarge'],
    ]);
  });
});

describe('the order of the rules is fixed, and the first that is broken is reported (ADR 0174)', () => {
  const key = JSON.parse('{"constructor": 1}') as unknown;
  const big = 'x'.repeat(MAX_JSON_BYTES);

  test('the keys before everything a walk finds', () => {
    expect(ruleOf([key, nested(20, 'list'), NUL, Infinity, big])).toBe('forbiddenKey');
  });

  test('what is no JSON, then the depth, then the texts, then the numbers, and the size last', () => {
    expect(ruleOf([undefined, nested(20, 'list'), NUL, Infinity, big])).toBe('type');
    expect(ruleOf([nested(20, 'list'), NUL, Infinity, big])).toBe('depth');
    expect(ruleOf([NUL, Infinity, big])).toBe('invalidText');
    expect(ruleOf([Infinity, big])).toBe('number');
    expect(ruleOf([big])).toBe('tooLarge');
  });

  test('whatever the order they stand in', () => {
    expect(ruleOf([big, Infinity, NUL, nested(20, 'list')])).toBe('depth');
    expect(ruleOf({ z: Infinity, a: NUL })).toBe('invalidText');
  });

  test('one problem for a field, however many rules its value breaks', () => {
    expect(problems({ payload: [NUL, Infinity], small: [Infinity, big] })).toEqual([
      [['payload'], 'invalidText'],
      [['small'], 'number'],
    ]);
  });
});

describe('a problem names the field and the rule, and nothing of the value (ADR 0170, 0174)', () => {
  test.each([
    ['a text at the top', MARKER],
    ['a key that is never accepted', JSON.parse(`{"${MARKER}": {"prototype": "${MARKER}"}}`)],
    ['a depth', { [MARKER]: nested(11, 'list', MARKER) }],
    ['a text that is none', { [MARKER]: `${MARKER}${NUL}` }],
    ['a key that is no text', { [`${MARKER}${NUL}`]: MARKER }],
    ['a number', { [MARKER]: [MARKER, Infinity] }],
    ['something that is no JSON', { [MARKER]: [MARKER, undefined] }],
    ['a size', { [MARKER]: MARKER.repeat(10_000) }],
  ])('%s', (_what, value) => {
    const result = check({ payload: value as unknown });
    if (result.ok) throw new Error('Expected a refusal.');
    expect(result.problems).toHaveLength(1);
    // The path stops at the field: every further step would be a key or a position a client wrote.
    expect(result.problems[0]?.fieldPath).toEqual(['payload']);
    expect(result.problems[0]?.field).toBe('payload');
    expect(JSON.stringify(result.problems)).not.toContain(MARKER);
  });
});

describe('what the database is given and what is read from it (ADR 0174)', () => {
  test('one column, read as text and parsed where the value is made', () => {
    expect(columnsOfField('payload', PAYLOAD)).toEqual([
      {
        column: 'payload',
        member: null,
        kind: 'text',
        isJsonText: true,
        isList: false,
        selectedAs: 'asText',
      },
    ]);
    expect(fieldValue('payload', PAYLOAD, { payload: '{"b": 1, "a": [true, null]}' })).toEqual({
      b: 1,
      a: [true, null],
    });
    expect(fieldValue('payload', PAYLOAD, { payload: '[]' })).toEqual([]);
    expect(fieldValue('payload', PAYLOAD, { payload: null })).toBeNull();
  });

  test('the statement is given an expression, never the object or the list: null stays null', () => {
    for (const value of [{ a: 1 }, [1, 2], [], {}]) {
      const { main } = columnsOf(events, new Map([['payload', value]]));
      // A list handed to the driver would become a PostgreSQL array.
      expect(main['payload']).not.toBe(value);
      expect(Array.isArray(main['payload'])).toBe(false);
      expect(typeof (main['payload'] as { toOperationNode?: unknown }).toOperationNode).toBe(
        'function',
      );
    }
    expect(columnsOf(events, new Map([['payload', null]])).main).toEqual({ payload: null });
  });

  test('a column that holds a scalar, the JSON null or an object where text is read is a fault of the program', () => {
    for (const held of ['5', '"text"', 'null', 'true']) {
      expect(() => fieldValue('payload', PAYLOAD, { payload: held })).toThrow(TypeError);
    }
    expect(() => fieldValue('payload', PAYLOAD, { payload: { a: 1 } })).toThrow(TypeError);
    expect(() => jsonFromText('{')).toThrow(SyntaxError);
  });

  test('the text of a value has no spaces, and is what its size is measured on', () => {
    expect(jsonText({ a: [1, 'č', null], b: {} })).toBe('{"a":[1,"č",null],"b":{}}');
  });
});

describe('a publish of a json field (ADR 0086)', () => {
  const rulesOf = (collectionOf: CollectionDefinition, main: Record<string, string | null>) =>
    checkPublish({
      collection: collectionOf,
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      main,
      localized: new Map(),
    }).problems.map((problem) => [problem.fieldPath, problem.rule]);

  test('a stored value is checked as it is read: {} and [] satisfy required, and no value does not', () => {
    const required = collection({ payload: { ...PAYLOAD, required: true } });
    expect(rulesOf(required, { payload: '{}' })).toEqual([]);
    expect(rulesOf(required, { payload: '[]' })).toEqual([]);
    expect(rulesOf(required, { payload: null })).toEqual([[['payload'], 'required']]);
  });

  test('a value stored under a larger limit is not published under a lower one: the rules of today hold for what is published', () => {
    const lowered = collection({ payload: { ...PAYLOAD, maxBytes: 10 } });
    expect(rulesOf(lowered, { payload: '{"a": 1}' })).toEqual([]);
    expect(rulesOf(lowered, { payload: '{"a": "longer than ten"}' })).toEqual([
      [['payload'], 'tooLarge'],
    ]);
  });
});

describe('a query (ADR 0151)', () => {
  const query = (input: unknown) =>
    checkQuery({
      collection: events,
      perspective: 'working',
      locale: 'hr',
      locales: ['hr', 'en'],
      defaultLocale: 'hr',
      input,
    });
  const rules = (input: unknown): unknown[] => {
    const result = query(input);
    return result.ok ? [] : result.problems.map((problem) => [problem.path, problem.rule]);
  };

  test('a filter asks whether the field has a value, and nothing else', () => {
    expect(rules({ filter: { payload: { null: true } } })).toEqual([]);
    expect(rules({ filter: { payload: { null: false } } })).toEqual([]);
  });

  test.each(['eq', 'ne', 'in', 'lt', 'contains', 'startsWith'])(
    'the operator %s is none of a json field, whatever it is given',
    (operator) => {
      for (const value of [{ a: 1 }, [1], '{"a":1}', 5, null]) {
        const found = rules({ filter: { payload: { [operator]: value } } });
        expect(found).toHaveLength(1);
        expect(JSON.stringify(found)).toContain('filter.payload');
      }
    },
  );

  test('a key of the value is no part of a filter: nothing looks into the value', () => {
    expect(rules({ filter: { payload: { a: { eq: 1 } } } })).toHaveLength(1);
  });

  test('no list is sorted by it', () => {
    expect(rules({ sort: [{ field: 'payload', direction: 'asc' }] })).toEqual([
      ['sort[0].field', 'notSortable'],
    ]);
  });
});

describe('what the admin is told of a json field', () => {
  test('its type, that a list is filtered by it and not sorted, and nothing of its limit', () => {
    const { collections } = describeProject({
      locales: ['hr'],
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
      collections: [events],
    });
    const fields = collections[0]?.fields ?? [];
    expect(fields.find((field) => field.name === 'small')).toEqual({
      name: 'small',
      type: 'json',
      required: false,
      localized: false,
      private: false,
      hasDefault: false,
      filterable: true,
      sortable: false,
    });
  });
});
