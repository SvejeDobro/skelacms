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
   * The shape of a value with these rules in the schema that is run on a
   * write (ADR 0068): its JSON type and nothing else. It says the kind of
   * the value, which the part of the type in the data layer names (ADR
   * 0154), or a list where the field holds one (ADR 0180); a test holds
   * the two together.
   */
  readonly shape: (rules: FieldRulesByType[Type]) => JsonSchema;
  /**
   * What the description of a write says of a value with these rules
   * (ADR 0068). Documentation: it is never compiled to check a request.
   */
  readonly describeWrite: (rules: FieldRulesByType[Type]) => JsonSchema;
  /**
   * The name of the input a GraphQL schema filters a field of this type
   * with (ADR 0075, 0120). The config validator counts it among the names
   * no collection may give.
   */
  readonly graphqlFilter: string;
  /**
   * The same for a field of this type whose value is a list (ADR 0182), or
   * undefined for a type that holds none.
   */
  readonly graphqlListFilter: string | undefined;
}
