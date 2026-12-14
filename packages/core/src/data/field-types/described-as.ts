import type { FieldType } from '../../schema/field-definition.ts';
import type { EveryFieldDescription } from '../reads/field-description.ts';

/**
 * The description of a field of one type: what is said of every field, and
 * between its members what only this type says. The order of the members
 * is the order the admin API has always sent them in.
 */
export function describedAs<Type extends FieldType, Own extends object>(
  type: Type,
  every: EveryFieldDescription,
  own: Own,
) {
  const { name, filterable, sortable, ...between } = every;
  return { name, type, ...between, ...own, filterable, sortable };
}
