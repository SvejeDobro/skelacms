import { checkWrite, type WriteValue, writeRefused } from '../writes/check-write.ts';
import { generateSlug } from './generate-slug.ts';
import type { BeforeWriteHook, HookContext, WriteToHook } from './hook.ts';

/**
 * The hooks of the core, in the order they run. Hooks registered by
 * plugins come with the plugin API; until then this list is the registry.
 */
const BEFORE_WRITE: readonly BeforeWriteHook[] = [generateSlug];

/**
 * Runs the hooks before a write, inside its transaction, and returns the
 * values to write.
 *
 * The values came through `checkWrite` once already. What the hooks set
 * goes through it again, together with the rest: a hook is code, and its
 * output is still input to the database. A later hook sees what an earlier
 * one set.
 *
 * @param hooks the hooks to run. Only a test passes its own.
 * @throws CmsError `VALIDATION_FAILED` when a hook refuses the write, or sets what the definition refuses
 */
export async function runBeforeWrite(
  context: HookContext,
  write: WriteToHook,
  defaultLocale: string,
  hooks: readonly BeforeWriteHook[] = BEFORE_WRITE,
): Promise<ReadonlyMap<string, WriteValue>> {
  const values = new Map(write.values);
  const changed = new Set<string>();
  for (const hook of hooks) {
    const set = await hook(context, { ...write, values: new Map(values) });
    for (const [name, value] of set ?? []) {
      values.set(name, value);
      changed.add(name);
    }
  }
  if (changed.size === 0) return write.values;

  // A read-only field that the operation filled in itself is not sent to
  // the check again, which would refuse it as written from outside. One
  // that a hook set is sent, and refused.
  const { fields } = context.collection;
  const again = [...values].filter(
    ([name]) => changed.has(name) || fields[name]?.readOnly !== true,
  );
  const checked = checkWrite({
    collection: context.collection,
    operation: write.operation,
    locale: context.locale,
    defaultLocale,
    input: Object.fromEntries(again),
  });
  if (!checked.ok) throw writeRefused(context.collection, checked.problems);
  return new Map([...values, ...checked.values]);
}
