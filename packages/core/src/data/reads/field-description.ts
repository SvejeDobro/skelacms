import type { FieldType, LocalizedText, Required } from '../../schema/field-definition.ts';

export interface OptionDescription {
  readonly value: string;
  readonly label?: LocalizedText;
}

export interface FieldDescription {
  readonly name: string;
  readonly type: FieldType;
  readonly label?: LocalizedText;
  readonly required: Required;
  readonly localized: boolean;
  /** Never shown by the delivery API. The admin marks it. */
  readonly private: boolean;
  /** Of a text. */
  readonly multiline?: boolean;
  /** Of a text that has one, and of every slug: in code points. */
  readonly maxLength?: number;
  /** Of an enum, in the order of the definition. */
  readonly options?: readonly OptionDescription[];
  /** Of a slug: the field it is generated from when it is left empty. */
  readonly from?: string;
  /** Whether a list of the working state can be filtered by it. */
  readonly filterable: boolean;
  /** Whether a list of the working state can be sorted by it. */
  readonly sortable: boolean;
}

/** What only some types say of a field: each part gives its own (ADR 0146). */
export type FieldDescriptionByType = Pick<
  FieldDescription,
  'multiline' | 'maxLength' | 'options' | 'from'
>;
