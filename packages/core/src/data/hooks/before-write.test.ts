import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, test } from 'vitest';

import { CmsError } from '../../errors/cms-error.ts';
import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import { articles } from '../../testing/collections/articles/collection.ts';
import { samples } from '../../testing/collections/samples/collection.ts';
import type { DatabaseHandle, Tables } from '../database.ts';
import type { WriteValue } from '../writes/check-write.ts';
import { runBeforeWrite } from './before-write.ts';
import type { BeforeWriteHook, HookContext } from './hook.ts';

// What holds for every hook: what it sets is checked like input. The hooks
// here touch no database, so the transaction is one that fails when used.

const unused: DatabaseHandle = new Kysely<Tables>({
  dialect: new PostgresDialect({
    pool: () => Promise.reject(new Error('This test must not reach the database.')),
  }),
});

const withStamp = {
  ...articles,
  fields: {
    ...articles.fields,
    stamp: { id: 'fld_aaaaaaaa', type: 'text', readOnly: true, defaultFrom: 'uuid' },
  },
} as CollectionDefinition;

function context(collection: CollectionDefinition = articles): HookContext {
  return {
    transaction: unused,
    perspective: 'working',
    actor: { kind: 'system' },
    locale: 'hr',
    collection,
  };
}

const values = (entries: Record<string, WriteValue>) => new Map(Object.entries(entries));
const sets =
  (entries: Record<string, WriteValue>): BeforeWriteHook =>
  () =>
    Promise.resolve(values(entries));
const run = (
  hooks: BeforeWriteHook[],
  sent: Record<string, WriteValue>,
  collection: CollectionDefinition = articles,
) =>
  runBeforeWrite(context(collection), { operation: 'create', values: values(sent) }, 'hr', hooks);

async function problems(action: Promise<unknown>): Promise<unknown> {
  try {
    await action;
  } catch (error) {
    if (error instanceof CmsError && error.code === 'VALIDATION_FAILED') {
      return error.details?.['problems'];
    }
    throw error;
  }
  throw new Error('Expected the write to be refused.');
}

describe('the hooks before a write', () => {
  test('hooks that set nothing leave the values as they were, the same map', async () => {
    const sent = values({ title: 'Naslov', status: 'idea' });
    const nothing: BeforeWriteHook = () => Promise.resolve(undefined);
    expect(
      await runBeforeWrite(context(), { operation: 'create', values: sent }, 'hr', [nothing]),
    ).toBe(sent);
  });

  test('what a hook sets is added to the values', async () => {
    const result = await run([sets({ body: 'Tekst.' })], { title: 'Naslov', status: 'idea' });
    expect(Object.fromEntries(result)).toEqual({
      title: 'Naslov',
      status: 'idea',
      body: 'Tekst.',
    });
  });

  test('a later hook sees what an earlier one set, and neither can change the map it was given', async () => {
    const seen: unknown[] = [];
    const second: BeforeWriteHook = (_context, write) => {
      seen.push(write.values.get('body'));
      (write.values as Map<string, WriteValue>).set('title', 'Changed behind the back');
      return Promise.resolve(undefined);
    };
    const result = await run([sets({ body: 'Tekst.' }), second], {
      title: 'Naslov',
      status: 'idea',
    });
    expect(seen).toEqual(['Tekst.']);
    expect(result.get('title')).toBe('Naslov');
  });

  test.each([
    ['a value the field refuses', { status: 'nepoznat' }, { field: 'status', rule: 'option' }],
    ['a slug that is no slug', { slug: 'Not A Slug' }, { field: 'slug', rule: 'format' }],
    ['a text over the limit', { title: 'a'.repeat(201) }, { field: 'title', rule: 'maxLength' }],
    [
      'a field the collection does not have',
      { nope: 'x' },
      { field: 'nope', rule: 'unknownField' },
    ],
    ['a system column', { _version: '9' }, { field: '_version', rule: 'unknownField' }],
    ['an empty required field', { title: null }, { field: 'title', rule: 'required' }],
  ])('a hook that sets %s is refused like input', async (_name, set, problem) => {
    expect(
      await problems(
        run([sets(set as Record<string, WriteValue>)], { title: 'Naslov', status: 'idea' }),
      ),
    ).toMatchObject([problem]);
  });

  test('a read-only field the operation filled in passes the second check; one a hook sets does not', async () => {
    const sent = { title: 'Naslov', status: 'idea', stamp: 'filled-by-the-operation' };
    const result = await run([sets({ body: 'Tekst.' })], sent, withStamp);
    expect(result.get('stamp')).toBe('filled-by-the-operation');

    expect(await problems(run([sets({ stamp: 'by-a-hook' })], sent, withStamp))).toMatchObject([
      { field: 'stamp', rule: 'readOnly' },
    ]);
  });

  test('an error a hook throws is the error of the write', async () => {
    const failing: BeforeWriteHook = () => Promise.reject(new Error('The hook failed.'));
    await expect(run([failing], { title: 'Naslov', status: 'idea' })).rejects.toThrow(
      'The hook failed.',
    );
  });
});

describe('a list that a hook sets (ADR 0180, 0181)', () => {
  const place = (found: unknown): unknown =>
    (found as { fieldPath: unknown; rule: string }[]).map(({ fieldPath, rule }) => [
      fieldPath,
      rule,
    ]);
  const set = (labels: unknown) =>
    // A hook is code: nothing holds it to the type of a value.
    run([sets({ labels: labels as WriteValue })], { name: 'a' }, samples);

  test('is written when it is a list of options, in the order the hook gave', async () => {
    expect((await set(['sale', 'new'])).get('labels')).toEqual(['sale', 'new']);
  });

  test('with one option twice is refused at the position of the second', async () => {
    expect(place(await problems(set(['eco', 'sale', 'eco'])))).toEqual([
      [['labels', 2], 'duplicate'],
    ]);
  });

  test('with an element that is no option, or of another kind, or a list, is refused at its position', async () => {
    expect(place(await problems(set(['eco', 'sale', 'gone'])))).toEqual([
      [['labels', 2], 'option'],
    ]);
    expect(place(await problems(set(['eco', 'sale', 5])))).toEqual([[['labels', 2], 'type']]);
    expect(place(await problems(set(['eco', 'sale', null])))).toEqual([[['labels', 2], 'type']]);
    expect(place(await problems(set(['eco', 'sale', ['new']])))).toEqual([[['labels', 2], 'type']]);
  });

  test('that is a text, also one written as an array of PostgreSQL, is refused as no list', async () => {
    expect(place(await problems(set('{eco,sale}')))).toEqual([[['labels'], 'type']]);
    expect(place(await problems(set('eco')))).toEqual([[['labels'], 'type']]);
  });

  test('that is empty is no value', async () => {
    expect((await set([])).get('labels')).toBeNull();
  });
});
