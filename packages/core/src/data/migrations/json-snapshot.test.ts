import { describe, expect, test } from 'vitest';

import { checkSnapshotShape } from '../../schema/validation/check-snapshot-shape.ts';
import { formatSnapshot } from './migration-file.ts';
import { hashStorageModel } from './storage-hash.ts';
import { ARTICLES, modelOf, withJson } from './testing/storage-fixtures.ts';

// A json column and the rule of its top in a snapshot and in the hash (plan
// repository, ADR 0174). The model is built by hand: no field type builds
// it yet.

const BASE = modelOf(ARTICLES);
const MODEL = withJson(BASE, ARTICLES.id, { id: 'fld_aaaaaaaa', name: 'settings' });

/** The snapshot of the model as it is on disk, with one thing in it changed by hand. */
const edited = (change: (text: string) => string): unknown =>
  JSON.parse(change(formatSnapshot(MODEL)));

describe('a snapshot with a json column', () => {
  test('is read back as the model it was written from', () => {
    const read = checkSnapshotShape(JSON.parse(formatSnapshot(MODEL)));

    expect(read.isValid).toBe(true);
    expect(read.isValid && hashStorageModel(read.snapshot)).toBe(hashStorageModel(MODEL));
    expect(formatSnapshot(MODEL)).toContain('"type": "jsonb"');
    expect(formatSnapshot(MODEL)).toContain('"rule": "jsonTop"');
  });

  test('the column and its rule change the hash of the model, and the rule alone does too', () => {
    const withoutRule = {
      ...MODEL,
      tables: MODEL.tables.map((table) => ({
        ...table,
        constraints: table.constraints.filter((one) => !one.name.endsWith('_top_check')),
      })),
    };
    const hashes = [BASE, MODEL, withoutRule].map(hashStorageModel);

    expect(new Set(hashes).size).toBe(3);
  });

  test.each(['json', 'jsonb[]', 'JSONB', 'jsonb; drop table content.articles', 'jsonpath'])(
    'a column type edited to %s is not the shape of a snapshot',
    (type) => {
      const read = checkSnapshotShape(edited((text) => text.replaceAll('"type": "jsonb"', `"type": ${JSON.stringify(type)}`)));
      expect(read.isValid).toBe(false);
    },
  );

  test.each([
    ['another name of the rule', '"rule": "jsonTop"', '"rule": "jsonObject"'],
    ['a member the rule does not have', '"rule": "jsonTop"', '"rule": "jsonTop", "types": ["string"]'],
  ])('a rule edited to have %s is not the shape of a snapshot', (_what, from, to) => {
    const read = checkSnapshotShape(edited((text) => text.replaceAll(from, to)));
    expect(read.isValid).toBe(false);
  });
});
