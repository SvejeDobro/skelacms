import type { SlugField } from '../../schema/field-definition.ts';
import { columnName, localeTableName, mainTableName } from '../migrations/database-names.ts';
import { type WriteValue, writeRefused } from '../writes/check-write.ts';
import { WORKING } from '../writes/written-document.ts';
import type { BeforeWriteHook, HookContext, WriteToHook } from './hook.ts';
import { slugify } from './slugify.ts';

/**
 * The longest slug that is generated for a field without a `maxLength`.
 * A slug is indexed, and an index entry has a size limit.
 */
export const GENERATED_SLUG_LIMIT = 200;

/**
 * Generates a slug from its source field when the slug is empty
 * (plan repository, ADR 0064). The golden example of a hook.
 *
 * - On a create: when no slug was sent and the source has a value.
 * - On an update: when the update gives the source a value, names no slug,
 *   and the document has none in this locale.
 * - A slug that exists is never changed, and one that was sent is never
 *   touched: the check already accepted or refused it.
 *
 * The read on an update takes no lock. It does not need one: every save
 * increments the version, and the `UPDATE` that follows checks it, so a
 * save that slipped in between fails this one as a version conflict.
 *
 * @throws CmsError `VALIDATION_FAILED` on the slug field when nothing of the source can be in a slug
 */
export const generateSlug: BeforeWriteHook = async (context, write) => {
  const set = new Map<string, WriteValue>();

  for (const [name, field] of Object.entries(context.collection.fields)) {
    if (field.type !== 'slug') continue;
    // A slug that was sent stays. On an update, null was sent to clear it.
    const sent = write.values.get(name);
    if (typeof sent === 'string' || (write.operation === 'update' && sent === null)) continue;

    const source = write.values.get(field.from);
    if (typeof source !== 'string' || source === '') continue;
    if (write.operation === 'update' && (await hasSlug(context, write.id, name, field))) continue;

    const slug = slugify(source, field.maxLength ?? GENERATED_SLUG_LIMIT);
    if (slug === '') {
      throw writeRefused(context.collection, [
        {
          field: name,
          ...(field.localized === true ? { locale: context.locale } : {}),
          rule: 'generated',
          message: `"${name}" could not be generated from "${field.from}": nothing of it can be in a slug. Send a slug.`,
        },
      ]);
    }
    set.set(name, slug);
  }

  return set.size > 0 ? set : undefined;
};

/** Whether the document has a slug already, in the locale of the write when the field is localized. */
async function hasSlug(
  context: HookContext,
  id: (WriteToHook & { operation: 'update' })['id'],
  name: string,
  field: SlugField,
): Promise<boolean> {
  // Names come from the definition, which passed the config validator.
  const content = context.transaction.withSchema(WORKING);
  const column = columnName(name);
  const row =
    field.localized === true
      ? await content
          .selectFrom(localeTableName(context.collection.name))
          .select(column)
          .where('_document_id', '=', id)
          .where('_locale', '=', context.locale)
          .executeTakeFirst()
      : await content
          .selectFrom(mainTableName(context.collection.name))
          .select(column)
          .where('id', '=', id)
          .executeTakeFirst();
  const current = row?.[column];
  return current !== undefined && current !== null && current !== '';
}
