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
interface ContextBase {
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
