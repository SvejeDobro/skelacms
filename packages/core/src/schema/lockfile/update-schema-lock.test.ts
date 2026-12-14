import { describe, expect, test } from 'vitest';

import { articles } from '../../testing/collections/articles/collection.ts';
import { hashDefinition } from '../hash-definition.ts';
import {
  events,
  LOCALES,
  notes,
  notesRenamed,
  notesWithoutBody,
} from './testing/lockfile-fixtures.ts';
import { updateSchemaLock } from './update-schema-lock.ts';

/** Locks the collections and returns the lockfile text. Fails the test on any problem. */
function lock(
  collections: readonly unknown[],
  lockfileText?: string,
  retire: readonly string[] = [],
): string {
  const result = updateSchemaLock({ lockfileText, collections, locales: LOCALES, retire });
  expect(result.problems).toEqual([]);
  if (result.lockfileText === undefined) throw new Error('no lockfile text');
  return result.lockfileText;
}

/** The problems of a lock that is expected to fail, as "collection path: CODE". */
function refused(
  collections: readonly unknown[],
  lockfileText?: string,
  retire: readonly string[] = [],
): string[] {
  const result = updateSchemaLock({ lockfileText, collections, locales: LOCALES, retire });
  expect(result.lockfileText).toBeUndefined();
  return result.problems.map((problem) => `${problem.collection} ${problem.path}: ${problem.code}`);
}

function messages(
  collections: readonly unknown[],
  lockfileText?: string,
  retire: readonly string[] = [],
): string {
  return updateSchemaLock({ lockfileText, collections, locales: LOCALES, retire })
    .problems.map((problem) => problem.message)
    .join('\n');
}

describe('the first lockfile', () => {
  test('records every id, the names and one hash per collection, in the fixed formatting', () => {
    expect(lock([notes, events])).toBe(`{
  "lockfileVersion": 1,
  "collections": {
    "col_eeeeeeee": {
      "name": "events",
      "hash": "${hashDefinition(events)}",
      "fields": {
        "fld_ssssssss": {
          "name": "startsOn"
        }
      },
      "retiredFields": {}
    },
    "col_nnnnnnnn": {
      "name": "notes",
      "hash": "${hashDefinition(notes)}",
      "fields": {
        "fld_bbbbbbbb": {
          "name": "body"
        },
        "fld_tttttttt": {
          "name": "title"
        }
      },
      "retiredFields": {}
    }
  }
}
`);
  });

  test('the order in which the collections are given does not change the file', () => {
    expect(lock([events, notes])).toBe(lock([notes, events]));
  });

  test('the ids of the articles collection, made by hand, are accepted and recorded', () => {
    const result = updateSchemaLock({
      lockfileText: undefined,
      collections: [articles],
      locales: ['hr', 'en'],
    });

    expect(result.problems).toEqual([]);
    expect(result.lockfileText).toContain('"col_7d5ycgx6"');
    for (const field of Object.values(articles.fields)) {
      expect(result.lockfileText).toContain(`"${field.id}"`);
    }
  });

  test('a project without collections has an empty lockfile', () => {
    expect(lock([])).toBe('{\n  "lockfileVersion": 1,\n  "collections": {}\n}\n');
  });
});

describe('a lockfile that exists', () => {
  test('locking again without a change gives the same bytes', () => {
    const first = lock([notes, events]);

    expect(lock([notes, events], first)).toBe(first);
  });

  test('a new field and a new collection are added', () => {
    const first = lock([notesWithoutBody]);

    expect(lock([notes, events], first)).toBe(lock([notes, events]));
  });

  test('a renamed field keeps its id; the name and the hash follow the definition', () => {
    const first = lock([notes]);
    const second = lock([notesRenamed], first);

    expect(second).toContain('"fld_bbbbbbbb": {\n          "name": "content"');
    expect(second).toContain(hashDefinition(notesRenamed));
    expect(second).not.toContain('lastName');
    expect(second).not.toContain('"body"');
  });

  test('a renamed collection keeps its entry', () => {
    const first = lock([notes]);
    const second = lock([{ ...notes, name: 'memos' }], first);

    expect(second).toContain('"col_nnnnnnnn": {\n      "name": "memos"');
  });
});

describe('a deleted field', () => {
  test('is never retired silently: it is reported with its name and id, and nothing is written', () => {
    const first = lock([notes]);

    expect(refused([notesWithoutBody], first)).toEqual([
      'notes fields.body: CONFIG_RETIREMENT_NOT_CONFIRMED',
    ]);
    expect(messages([notesWithoutBody], first)).toContain('The field "body" (fld_bbbbbbbb)');
    expect(messages([notesWithoutBody], first)).toContain('--retire fld_bbbbbbbb');
  });

  test('putting the field back needs nothing else', () => {
    const first = lock([notes]);

    expect(refused([notesWithoutBody], first)).toHaveLength(1);
    expect(lock([notes], first)).toBe(first);
  });

  test('is retired with its last name when that is confirmed', () => {
    const first = lock([notes]);
    const second = lock([notesWithoutBody], first, ['fld_bbbbbbbb']);

    expect(second).toBe(`{
  "lockfileVersion": 1,
  "collections": {
    "col_nnnnnnnn": {
      "name": "notes",
      "hash": "${hashDefinition(notesWithoutBody)}",
      "fields": {
        "fld_tttttttt": {
          "name": "title"
        }
      },
      "retiredFields": {
        "fld_bbbbbbbb": {
          "lastName": "body"
        }
      }
    }
  }
}
`);
  });

  test('the last name is the name at the time of the last lock, after a rename', () => {
    const renamed = lock([notesRenamed], lock([notes]));
    const second = lock([notesWithoutBody], renamed, ['fld_bbbbbbbb']);

    expect(second).toContain('"lastName": "content"');
  });

  test('stays retired through later locks', () => {
    const retired = lock([notesWithoutBody], lock([notes]), ['fld_bbbbbbbb']);

    expect(lock([notesWithoutBody], retired)).toBe(retired);
  });

  test('every missing field is reported, not only the first', () => {
    const first = lock([notes]);
    const empty = { ...notes, fields: {} };

    expect(refused([empty], first).sort()).toEqual([
      'notes fields.body: CONFIG_RETIREMENT_NOT_CONFIRMED',
      'notes fields.title: CONFIG_RETIREMENT_NOT_CONFIRMED',
    ]);
  });
});

describe('a reused id', () => {
  test('a retired field id cannot come back, and the message says what it belonged to', () => {
    const retired = lock([notesWithoutBody], lock([notes]), ['fld_bbbbbbbb']);
    const reusing = {
      ...notes,
      fields: {
        title: { id: 'fld_tttttttt', type: 'text' },
        summary: { id: 'fld_bbbbbbbb', type: 'text' },
      },
    };

    expect(refused([reusing], retired)).toEqual(['notes fields.summary.id: CONFIG_ID_REUSED']);
    expect(messages([reusing], retired)).toContain(
      'The id "fld_bbbbbbbb" belonged to the field "body" of the collection "notes", which was deleted.',
    );
  });

  test('a retired field id cannot be used in another collection either', () => {
    const retired = lock([notesWithoutBody, events], lock([notes, events]), ['fld_bbbbbbbb']);
    const reusing = {
      ...events,
      fields: {
        startsOn: { id: 'fld_ssssssss', type: 'date' },
        place: { id: 'fld_bbbbbbbb', type: 'text' },
      },
    };

    expect(refused([notesWithoutBody, reusing], retired)).toEqual([
      'events fields.place.id: CONFIG_ID_REUSED',
    ]);
  });

  test('a field cannot move to another collection and keep its id', () => {
    const first = lock([notes, events]);
    const moved = {
      ...events,
      fields: {
        startsOn: { id: 'fld_ssssssss', type: 'date' },
        body: { id: 'fld_bbbbbbbb', type: 'text' },
      },
    };

    expect(refused([notesWithoutBody, moved], first)).toEqual([
      'notes fields.body: CONFIG_RETIREMENT_NOT_CONFIRMED',
      'events fields.body.id: CONFIG_ID_REUSED',
    ]);
    expect(messages([notesWithoutBody, moved], first)).toContain(
      'is recorded for the field "body" of the collection "notes"',
    );
  });

  test('the id of a retired collection cannot come back', () => {
    const retired = lock([notes], lock([notes, events]), ['col_eeeeeeee']);

    expect(refused([notes, events], retired)).toEqual(['events id: CONFIG_ID_REUSED']);
    expect(messages([notes, events], retired)).toContain(
      'belonged to the collection "events", which was deleted',
    );
  });
});

describe('a deleted collection', () => {
  test('is reported and not retired silently', () => {
    const first = lock([notes, events]);

    expect(refused([notes], first)).toEqual(['events : CONFIG_RETIREMENT_NOT_CONFIRMED']);
    expect(messages([notes], first)).toContain('--retire col_eeeeeeee');
  });

  test('is retired with all its fields when that is confirmed, and its entry stays', () => {
    const first = lock([notes, events]);
    const second = lock([notes], first, ['col_eeeeeeee']);

    expect(second).toContain(`"col_eeeeeeee": {
      "lastName": "events",
      "hash": null,
      "fields": {},
      "retiredFields": {
        "fld_ssssssss": {
          "lastName": "startsOn"
        }
      }
    }`);
    expect(lock([notes], second)).toBe(second);
  });

  test('fields retired earlier stay in the retired collection', () => {
    const withoutBody = lock([notesWithoutBody], lock([notes]), ['fld_bbbbbbbb']);
    const gone = lock([], withoutBody, ['col_nnnnnnnn']);

    expect(gone).toContain('"lastName": "body"');
    expect(gone).toContain('"lastName": "title"');
  });
});

describe('an id that cannot be retired', () => {
  test.each([
    ['a field that is still defined', 'fld_bbbbbbbb', 'still the id of the field "body"'],
    [
      'a collection that is still defined',
      'col_nnnnnnnn',
      'still the id of the collection "notes"',
    ],
    ['an id the lockfile does not know', 'fld_zzzzzzzz', 'has no such id'],
  ])('%s', (_name, id, reason) => {
    const first = lock([notes]);

    expect(refused([notes], first, [id])).toEqual([
      '(schema.lock.json) : CONFIG_INVALID_RETIREMENT',
    ]);
    expect(messages([notes], first, [id])).toContain(reason);
  });

  test('an id that is already retired', () => {
    const retired = lock([notesWithoutBody], lock([notes]), ['fld_bbbbbbbb']);

    expect(messages([notesWithoutBody], retired, ['fld_bbbbbbbb'])).toContain('already retired');
  });

  test('a field of a collection that is gone as a whole: the collection is what is retired', () => {
    const first = lock([notes, events]);

    expect(refused([notes], first, ['fld_ssssssss'])).toEqual([
      'events : CONFIG_RETIREMENT_NOT_CONFIRMED',
      '(schema.lock.json) : CONFIG_INVALID_RETIREMENT',
    ]);
    expect(messages([notes], first, ['fld_ssssssss'])).toContain('col_eeeeeeee');
  });
});

describe('what stops a lock before it starts', () => {
  test('an invalid definition: the problems of the value check are returned and nothing is written', () => {
    const broken = { ...notes, name: 'Notes' };

    expect(refused([broken])).toEqual(['Notes name: CONFIG_INVALID_NAME']);
  });

  test('a definition without an id', () => {
    const withoutId: Record<string, unknown> = { ...notes };
    delete withoutId['id'];

    expect(refused([withoutId])).toEqual(['notes id: CONFIG_MISSING_OPTION']);
  });

  test('a lockfile that cannot be read', () => {
    expect(refused([notes], 'not json')).toEqual(['(schema.lock.json) : CONFIG_LOCKFILE_INVALID']);
  });
});
