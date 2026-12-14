import type { FieldDefinitionByType, FieldType } from '../field-definition.ts';
import type { FieldRulesByType } from '../field-rules.ts';
import type { JsonSchema } from '../json-schema.ts';

/**
 * What the schema layer knows of one field type (plan repository,
 * ADR 0146). Each type has one, in a file of its own beside this one, and
 * `SCHEMA_PARTS` holds them all.
 */
export interface SchemaPart<Type extends FieldType> {
  /**
   * The rules a value must keep, from the definition (ADR 0068). The check
   * of a write and both JSON Schemas of a document come from these, never
   * from the definition directly.
   */
  readonly rules: (field: FieldDefinitionByType[Type]) => FieldRulesByType[Type];
  /**
   * What the description of a write says of a value with these rules
   * (ADR 0068). Documentation: it is never compiled to check a request.
   */
  readonly describeWrite: (rules: FieldRulesByType[Type]) => JsonSchema;
}
