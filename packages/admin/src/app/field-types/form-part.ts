import type { FieldDescription } from '@skelacms/sdk';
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

export interface ControlProps {
  readonly field: FieldDescription;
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
 * It is not generic in the type and needs no pairing function: the
 * description of a field is one shape for every type.
 */
export interface FormPart {
  /** The control of the field in the form of a document. */
  readonly control: (props: ControlProps) => ReactNode;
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
