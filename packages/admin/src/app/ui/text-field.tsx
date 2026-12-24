import {
  FieldError,
  Input,
  Label,
  Text,
  TextArea,
  TextField as AriaTextField,
} from 'react-aria-components';

import styles from './field.module.css';

export interface TextFieldProps {
  /** What the field is, said to everyone: a visible label. */
  readonly label: string;
  readonly value: string;
  /** Called with the whole text at every change. */
  readonly onChange: (value: string) => void;
  /** Several lines of text. */
  readonly multiline?: boolean;
  /** Said beside the label, in words. It stops nothing: the server judges a save. */
  readonly requiredMark?: string;
  /** Help under the field: what it is for, how long it may be. */
  readonly description?: string;
  /** What is wrong with the value, one sentence each. With any, the field is marked invalid. */
  readonly problems?: readonly string[];
  /**
   * The language of the text in the field, when it is known and may differ
   * from the language of the interface: content. A screen reader chooses
   * its voice by it (WCAG 3.1.2). The label and the help stay in the
   * language of the page.
   */
  readonly lang?: string;
  /**
   * The field takes a number: a keyboard with digits where the device has
   * one, and for `decimal` one with the decimal sign of the device beside
   * them. It is still text that is typed, and nothing is refused here.
   */
  readonly numeric?: 'whole' | 'decimal';
  /**
   * The id of the problems of the group the field is the first input of
   * (`FieldGroup`), when the group has any: the field is invalid by them
   * and described by them, beside its own.
   */
  readonly groupProblems?: string;
}

/**
 * A field of text, of one line or of several. Its problems are sentences
 * under it, tied to it for a screen reader.
 */
export function TextField({
  label,
  value,
  onChange,
  multiline = false,
  requiredMark,
  description,
  problems = [],
  lang,
  numeric,
  groupProblems,
}: TextFieldProps) {
  return (
    <AriaTextField
      className={styles['field'] ?? ''}
      value={value}
      onChange={onChange}
      isInvalid={problems.length > 0 || groupProblems !== undefined}
      {...(groupProblems === undefined ? {} : { 'aria-describedby': groupProblems })}
    >
      <Label className={styles['label'] ?? ''}>
        {label}
        {requiredMark === undefined ? null : (
          <span className={styles['required']}>{` (${requiredMark})`}</span>
        )}
      </Label>
      {multiline ? (
        <TextArea className={`${styles['input'] ?? ''} ${styles['multiline'] ?? ''}`} lang={lang} />
      ) : (
        <Input
          className={styles['input'] ?? ''}
          lang={lang}
          {...(numeric === undefined
            ? {}
            : { inputMode: numeric === 'decimal' ? ('decimal' as const) : ('numeric' as const) })}
        />
      )}
      {description === undefined ? null : (
        <Text slot="description" className={styles['description'] ?? ''}>
          {description}
        </Text>
      )}
      <FieldError>
        {problems.map((problem) => (
          <p key={problem} className={styles['problem']}>
            {problem}
          </p>
        ))}
      </FieldError>
    </AriaTextField>
  );
}
