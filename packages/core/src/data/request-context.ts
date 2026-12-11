import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { AdminHandle, DeliveryHandle } from './database.ts';

/**
 * Who a piece of server code acts as (plan repository, ADR 0005): the
 * system, or a user. It is always stated, never assumed.
 */
export type Actor = { readonly kind: 'system' } | { readonly kind: 'user'; readonly id: string };

/**
 * **Temporary.** The one fixed user of the prototype, which stands for "is
 * logged in" until authentication exists (plan repository, prototype.md).
 * Nothing checks it and no table holds it.
 */
export const DEVELOPMENT_USER: Actor = {
  kind: 'user',
  id: '00000000-0000-7000-8000-000000000001',
};

/**
 * Everything an operation of the data layer needs that is not its own
 * input (plan repository, ADR 0009). It is passed explicitly: there is no
 * global database, user or locale.
 *
 * Jobs and CLI commands build the same context.
 */
/**
 * The mark of a context that came out of one of the two factories below.
 * The symbol is not exported, so a context cannot be written as an object:
 * every one has had its locale checked against the locales of the project.
 */
const CHECKED: unique symbol = Symbol('a checked request context');

interface ContextBase {
  readonly [CHECKED]: true;
  readonly actor: Actor;
  /** The locale this request reads and writes. */
  readonly locale: string;
  /** The locales of the project. */
  readonly locales: readonly string[];
  /**
   * The locale in which `required: 'always'` holds for localized fields
   * (ADR 0059). **Temporary:** until the project configuration exists, the
   * caller passes the first locale given to the tooling.
   */
  readonly defaultLocale: string;
}

/** The context of everything that reads or writes the working state. Its connection is the admin one. */
export interface WorkingContext extends ContextBase {
  readonly perspective: 'working';
  readonly database: AdminHandle;
}

/**
 * The context of a read of the published state. Its connection is the
 * delivery one, whichever API asks: the database role, and not this code,
 * is what keeps such a read out of `content` (plan repository, ADR 0073).
 */
export interface PublishedContext extends ContextBase {
  readonly perspective: 'published';
  readonly database: DeliveryHandle;
}

/**
 * The perspective decides the connection, and the type holds the two
 * together: a context of `published` with the admin connection does not
 * compile.
 */
export type RequestContext = WorkingContext | PublishedContext;

/** What a context is made from. The locale may come from a request; nothing about it is trusted. */
export interface ContextInput<Handle> {
  readonly database: Handle;
  readonly actor: Actor;
  readonly locale: string;
  readonly locales: readonly string[];
  readonly defaultLocale: string;
}

/**
 * The shape of a locale of a project: `hr`, `en`, `pt-BR`. A locale becomes
 * part of the name of a collation (ADR 0077), so its shape is held here,
 * where the list is taken in.
 */
const LOCALE_SHAPE = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/**
 * The locale of a context, taken **from the list** of the project's locales.
 * What a request sent only selects an entry of that list; it is never used
 * itself. A read derives the name of a collation from what this returns.
 */
function chosenLocale(input: ContextInput<unknown>): {
  locale: string;
  defaultLocale: string;
  locales: readonly string[];
} {
  const locales = [...input.locales];
  if (locales.length === 0 || locales.some((locale) => !LOCALE_SHAPE.test(locale))) {
    // The list is configuration, not input: a fault of the program.
    throw new TypeError('The locales of a project are a list of locales such as "hr" or "pt-BR".');
  }
  const defaultLocale = locales.find((locale) => locale === input.defaultLocale);
  if (defaultLocale === undefined) {
    throw new TypeError('The default locale is one of the locales of the project.');
  }
  const locale = locales.find((candidate) => candidate === input.locale);
  if (locale === undefined) {
    // The value is not repeated: a caller wrote it.
    throw new CmsError(
      ERROR_CODES.VALIDATION_FAILED,
      'The locale of the request is not a locale of the project.',
      {
        details: {
          problems: [
            {
              path: 'locale',
              rule: 'locale',
              message: 'The locale is not a locale of the project.',
            },
          ],
        },
      },
    );
  }
  return { locale, defaultLocale, locales };
}

/**
 * The context of a request that reads or writes the working state.
 *
 * @throws CmsError `VALIDATION_FAILED` when the locale is not a locale of the project; nothing has reached the database
 */
export function workingContext(input: ContextInput<AdminHandle>): WorkingContext {
  return {
    [CHECKED]: true,
    perspective: 'working',
    database: input.database,
    actor: input.actor,
    ...chosenLocale(input),
  };
}

/**
 * The context of a request that reads the published state, on the delivery connection.
 *
 * @throws CmsError `VALIDATION_FAILED` when the locale is not a locale of the project; nothing has reached the database
 */
export function publishedContext(input: ContextInput<DeliveryHandle>): PublishedContext {
  return {
    [CHECKED]: true,
    perspective: 'published',
    database: input.database,
    actor: input.actor,
    ...chosenLocale(input),
  };
}
