import { Kysely, PostgresDialect } from 'kysely';
import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import type { AdminHandle, DeliveryHandle, Tables } from './database.ts';
import {
  publishedContext,
  type PublishedContext,
  type WorkingContext,
  workingContext,
} from './request-context.ts';

// A context is made by one of two functions (plan repository, ADR 0073,
// 0077). They hold the perspective and the connection together, and take
// the locale of a request only as a choice from the locales of the project.

const unconnected = new Kysely<Tables>({
  dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('No database here.')) }),
});
const admin = unconnected as AdminHandle;
const delivery = unconnected as DeliveryHandle;
const base = {
  actor: { kind: 'system' },
  locale: 'hr',
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
} as const;

function refused(action: () => unknown): unknown {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('Expected a refusal.');
}

describe('a context', () => {
  test('holds the perspective of its factory, and the locale as the list has it', () => {
    const working = workingContext({ ...base, locale: 'en', database: admin });
    expect(working).toMatchObject({
      perspective: 'working',
      locale: 'en',
      defaultLocale: 'hr',
      timeZone: 'Europe/Zagreb',
    });
    expect(working.database).toBe(admin);
    const published = publishedContext({ ...base, database: delivery });
    expect(published).toMatchObject({ perspective: 'published', locale: 'hr' });
    expect(published.locales).toEqual(['hr', 'en']);
  });

  test.each([
    'de',
    'hr"; drop table content.articles; --',
    'hr-x-icu',
    'HR',
    ' hr',
    'hr ',
    '',
    'C',
    '__proto__',
  ])('cannot be made with a locale that is not on the list: %j', (locale) => {
    for (const make of [
      () => workingContext({ ...base, locale, database: admin }),
      () => publishedContext({ ...base, locale, database: delivery }),
    ]) {
      const error = refused(make);
      expect(error).toBeInstanceOf(CmsError);
      expect((error as CmsError).code).toBe('VALIDATION_FAILED');
      // What the caller sent is not repeated.
      if (locale.trim().length > 1) {
        expect(
          JSON.stringify([(error as CmsError).message, (error as CmsError).details]),
        ).not.toContain(locale.trim());
      }
    }
  });

  test.each([7, null, undefined, {}, ['hr']])('nor with a locale that is no text: %j', (locale) => {
    const error = refused(() =>
      publishedContext({ ...base, locale: locale as string, database: delivery }),
    );
    expect((error as CmsError).code).toBe('VALIDATION_FAILED');
  });

  // Plan repository, ADR 0152, 0161: the zone reaches SQL as a bound value,
  // and only a name of the rule is taken at all.
  test('a context that writes holds the time zone of the project, and takes no other text for one', () => {
    expect(workingContext({ ...base, database: admin }).timeZone).toBe('Europe/Zagreb');
    for (const timeZone of ['CET', '+01:00', "Europe/Zagreb'; drop", '', 'europe/zagreb']) {
      expect(() => workingContext({ ...base, timeZone, database: admin })).toThrow(TypeError);
    }
  });

  test('a list of locales that could not name a collation is a fault of the program, whatever was asked', () => {
    for (const locales of [[], ['hr', 'en"; drop'], ['hr', ''], ['HR']]) {
      expect(() => publishedContext({ ...base, locales, database: delivery })).toThrow(TypeError);
    }
    expect(() => workingContext({ ...base, defaultLocale: 'de', database: admin })).toThrow(
      TypeError,
    );
  });

  test('the locale it holds is the entry of the list, and the list is a copy', () => {
    const locales = ['hr', 'en'];
    const context = publishedContext({ ...base, locales, database: delivery });
    locales.push('de');
    expect(context.locales).toEqual(['hr', 'en']);
  });

  test('cannot hold the connection of the other perspective, and cannot be written by hand', () => {
    // @ts-expect-error The published perspective is read on the delivery connection.
    const wrong = publishedContext({ ...base, database: admin });
    // @ts-expect-error The working state is read and written on the admin connection.
    const alsoWrong = workingContext({ ...base, database: delivery });
    // @ts-expect-error A handle that says nothing about its connection is neither.
    const unmarked = publishedContext({ ...base, database: unconnected });
    // @ts-expect-error A context comes out of its factory: this one checked no locale.
    const byHand: PublishedContext = { ...base, perspective: 'published', database: delivery };
    // @ts-expect-error The same for the working one.
    const alsoByHand: WorkingContext = { ...base, perspective: 'working', database: admin };
    expect([wrong, alsoWrong, unmarked, byHand, alsoByHand]).toHaveLength(5);
  });
});
