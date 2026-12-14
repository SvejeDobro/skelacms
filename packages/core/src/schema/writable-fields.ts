import type { CollectionDefinition } from './collection-definition.ts';
import type { FieldDefinition } from './field-definition.ts';
import type { FieldRules } from './field-rules.ts';
import { withSchemaPart } from './field-types/schema-parts.ts';

/** A field as a write sees it. */
export interface WritableField {
  readonly name: string;
  readonly localized: boolean;
  readonly rules: FieldRules;
}

/**
 * The rules a value of a field must keep, derived from its definition
 * (plan repository, ADR 0068): the one source of the check of the data
 * layer and of both JSON Schemas of a document.
 */
export function fieldRules(field: FieldDefinition): FieldRules {
  return withSchemaPart<FieldRules>(field, (part, one) => part.rules(one));
}

/** The definitions of the fields a write may name, by name. A read-only field is not among them. */
export function writableDefinitions(
  collection: CollectionDefinition,
): readonly (readonly [name: string, field: FieldDefinition])[] {
  return Object.entries(collection.fields).filter(([, field]) => field.readOnly !== true);
}

/** The fields of a collection that a write may name. A read-only field is not among them. */
export function writableFields(collection: CollectionDefinition): readonly WritableField[] {
  return writableDefinitions(collection).map(([name, field]) => ({
    name,
    localized: field.localized === true,
    rules: fieldRules(field),
  }));
}
