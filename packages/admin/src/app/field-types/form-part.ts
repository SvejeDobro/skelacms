import type { FieldDescriptionByType, FieldType } from '@skelacms/sdk';
import type { ReactNode } from 'react';

import type { Speech } from '../texts/texts-context.tsx';

/** What every control of the form is given, whatever its type. */
export interface ControlValue {
  readonly label: string;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly requiredMark?: string;
  readonly problems: readonly string[];
}

export interface ControlProps<Type extends FieldType> {
  readonly field: FieldDescriptionByType[Type];
  readonly shared: ControlValue;
  /** The locale of the content being edited. */
  readonly locale: string;
  readonly texts: Speech['texts'];
  readonly label: Speech['label'];
}

/**
 * What the admin knows of one field type (plan repository, ADR 0146). Each
 * type has one, in a file of its own beside this one, and `FORM_PARTS`
 * holds them all.
 *
 * The description of a field is of its type: an enum has options, and a
 * text has none. So a part reads what its own type has, and `withFormPart`
 * pairs a field with the part of its type.
 */
export interface FormPart<Type extends FieldType> {
  /** The control of the field in the form of a document. */
  readonly control: (props: ControlProps<Type>) => ReactNode;
  /** A value that is not empty, as an editor reads it where it is only shown. */
  readonly shown: (
    field: FieldDescriptionByType[Type],
    value: string,
    label: Speech['label'],
  ) => string;
  /**
   * The value a document holds, as the text the form keeps for it. The
   * form holds every value as text: what the editor typed (ADR 0154).
   * Called with a value that is not empty.
   */
  readonly asTyped: (value: unknown) => string;
  /**
   * The text of the form, as the value a save sends. What cannot be read
   * as a value of the type is sent as it was typed, and the server says
   * what is wrong with it: the browser helps, the server judges (ADR 0136).
   * Called with a text that is not empty.
   */
  readonly asSent: (typed: string) => string | number;
  /**
   * The rule the admin has a sentence for, from the rule a problem names.
   * A rule that reads differently for this type gets a name of its own.
   */
  readonly ruleOf: (rule: string) => string;
  /**
   * Whether a value is text in a language: when the field is localized, it
   * is shown in the locale of the content (WCAG 3.1.2).
   */
  readonly isLanguage: boolean;
}
