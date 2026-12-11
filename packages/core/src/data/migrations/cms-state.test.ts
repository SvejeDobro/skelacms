import { describe, expect, test } from 'vitest';

import { type CmsState, cmsStateDifferences } from './cms-state.ts';

const BEFORE: CmsState = {
  objects: ['the relation cms.installation: owner x_owner', 'the schema cms: owner x_owner'],
  installation: ['{"owner_role": "x_owner"}'],
  migrations: ['{"number": 1}'],
};

describe('what a migration changed in cms', () => {
  test('nothing', () => {
    expect(cmsStateDifferences(BEFORE, structuredClone(BEFORE))).toEqual([]);
  });

  test('a new object is named', () => {
    const after = {
      ...BEFORE,
      objects: [...BEFORE.objects, 'the function cms.f(): owner x_owner'],
    };
    expect(cmsStateDifferences(BEFORE, after)).toEqual([
      'new or changed: the function cms.f(): owner x_owner',
    ]);
  });

  test('a dropped object is named', () => {
    const after = { ...BEFORE, objects: BEFORE.objects.slice(1) };
    expect(cmsStateDifferences(BEFORE, after)).toEqual([
      'gone or changed: the relation cms.installation: owner x_owner',
    ]);
  });

  test('a changed object is named as it is and as it was', () => {
    const after = {
      ...BEFORE,
      objects: ['the relation cms.installation: owner other', BEFORE.objects[1] ?? ''],
    };
    expect(cmsStateDifferences(BEFORE, after)).toEqual([
      'new or changed: the relation cms.installation: owner other',
      'gone or changed: the relation cms.installation: owner x_owner',
    ]);
  });

  test('changed rows are reported without their content', () => {
    const after = {
      ...BEFORE,
      installation: ['{"owner_role": "x; DROP SCHEMA content"}'],
      migrations: [...BEFORE.migrations, '{"number": 2}'],
    };
    expect(cmsStateDifferences(BEFORE, after)).toEqual([
      'the content of cms.installation was changed',
      'the content of cms.migrations was changed',
    ]);
  });

  test('rows in another order are a change', () => {
    const before = { ...BEFORE, migrations: ['a', 'b'] };
    expect(cmsStateDifferences(before, { ...before, migrations: ['b', 'a'] })).toHaveLength(1);
  });
});
