import type { CollectionDefinition } from '../../schema/collection-definition.ts';
import type { DatabaseHandle } from '../database.ts';
import type { Actor } from '../request-context.ts';
import type { WriteValue } from '../writes/check-write.ts';

/**
 * What a hook is given beside the write itself (plan repository, ADR 0009,
 * 0011): the transaction of the write, the perspective, who acts, and the
 * locale. A hook reads through this transaction and through nothing else,
 * so what it sees and what the operation writes are one unit.
 */
export interface HookContext {
  /** The transaction of the write. A hook never opens one of its own and never commits. */
  readonly transaction: DatabaseHandle;
  /** A write always goes to the working state. */
  readonly perspective: 'working';
  readonly actor: Actor;
  readonly locale: string;
  readonly collection: CollectionDefinition;
}

/** The write a hook runs before. Its values passed the check. */
export type WriteToHook =
  | { readonly operation: 'create'; readonly values: ReadonlyMap<string, WriteValue> }
  | {
      readonly operation: 'update';
      /** The document. It may not exist: the hook runs before the statement that finds out. */
      readonly id: string;
      /** Only the fields the update names. */
      readonly values: ReadonlyMap<string, WriteValue>;
    };

/**
 * A hook that runs before a create or an update, inside its transaction.
 *
 * It returns the fields it sets, by name, or nothing. It does not change
 * the map it was given. What it sets is checked like input: a hook cannot
 * write what the definition refuses.
 *
 * A hook is synchronous work in a transaction (ADR 0011): fast, and never
 * the network.
 */
export type BeforeWriteHook = (
  context: HookContext,
  write: WriteToHook,
) => Promise<ReadonlyMap<string, WriteValue> | undefined>;
