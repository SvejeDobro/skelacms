import type { FieldDescriptionByType, FieldType } from '@skelacms/sdk';
import type { ReactNode } from 'react';

import type { Speech } from '../texts/texts-context.tsx';
import type { KnownRule } from '../texts/texts.ts';

/**
 * A value a save sends for a field: of one of the kinds the API takes (ADR
 * 0154, 0170), the last of them a JSON object or list with anything of
 * JSON inside (ADR 0174).
 */
export type SentValue =
  string | number | boolean | Readonly<Record<string, unknown>> | readonly unknown[];

/**
 * A problem of a field, as its control is given it: the sentence, and where
 * in the value it is, which is the `fieldPath` of the problem after the
 * name of the field (plan repository, ADR 0170). Empty for a problem of the
 * value as a whole.
 */
export interface PlacedProblem {
  readonly at: readonly (string | number)[];
  readonly sentence: string;
}

/**
 * What a text of the form breaks that the browser stops a save for: the
 * rule, and where in the value it is, as `at` of a placed problem.
 */
export interface Unsendable {
  readonly rule: KnownRule;
  readonly at: readonly string[];
}

/** What every control of the form is given, whatever its type. */
export interface ControlValue {
  readonly label: string;
  readonly value: string;
  /**
   * The value the document was loaded with, as the form keeps one: the
   * empty text when it has none, and for a new document. It does not change
   * while the editor types, so a control may choose its shape by it.
   */
  readonly saved: string;
  readonly onChange: (value: string) => void;
  readonly requiredMark?: string;
  /**
   * What is wrong with the value: every problem of the field, each with
   * its place in the value. A control of one input says them all at that
   * input (`sentencesOf`). A control of several says each at the input of
   * its part, and what is at no part of its own at the whole control, so
   * that none is dropped (ADR 0172).
   */
  readonly placed: readonly PlacedProblem[];
}

/** The sentences of the problems of a field, for a control that says them all at one place. */
export function sentencesOf(placed: readonly PlacedProblem[]): string[] {
  return placed.map((problem) => problem.sentence);
}

export interface ControlProps<Type extends FieldType> {
  readonly field: FieldDescriptionByType[Type];
  readonly shared: ControlValue;
  /**
   * The sentence a control says under a private field. The form chooses it
   * by the collection: where nothing is published, "never published" would
   * say nothing true.
   */
  readonly privateNote: string;
  /**
   * The sentence a control says under a field that is not private when its
   * type has one to say: that everything in the value is public, parts an
   * editor may think technical too (a json value). The form chooses it by
   * the collection. `undefined` where nothing of the collection is public:
   * a collection without drafts that is not delivered.
   */
  readonly publicNote: string | undefined;
  /** The locale of the content being edited. */
  readonly locale: string;
  /** The time zone of the project: the zone every time is shown and typed in (ADR 0163). */
  readonly timeZone: string;
  readonly texts: Speech['texts'];
  /** The language of the interface: a number is shown and typed with its decimal sign (ADR 0166). */
  readonly language: Speech['language'];
  readonly label: Speech['label'];
  /**
   * The label of another field of the collection, by its name, as the form
   * shows it: for a control that says which field its value comes from.
   */
  readonly labelOfField: (name: string) => string;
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
    texts: Speech['texts'],
    /** A moment as the screen writes one, in the time zone of the project and with the zone named. */
    moment: (instant: string) => string,
    /** The language of the interface. */
    language: Speech['language'],
  ) => string;
  /**
   * The value a document holds, as the text the form keeps for it. The
   * form holds every value as text: what the editor typed (ADR 0154).
   * Called with a value that is not empty, and with the field: a value of
   * several members is one text by what the field says of them.
   */
  readonly asTyped: (value: unknown, field: FieldDescriptionByType[Type]) => string;
  /**
   * The text of the form, as the value a save sends. What cannot be read
   * as a value of the type is sent as it was typed, and the server says
   * what is wrong with it: the browser helps, the server judges (ADR 0136).
   * Called with a text that is not empty.
   */
  readonly asSent: (typed: string, field: FieldDescriptionByType[Type]) => SentValue;
  /**
   * The rule a text of the form breaks, and where in the value, that the
   * browser itself stops a save for, before anything is sent, with a sentence at the field: what
   * a wrong guess of the server's would save as another value (a decimal
   * typed with the wrong sign, ADR 0166). `() => undefined` for a type
   * whose values the server alone judges, which is the rule (ADR 0136).
   * Called with a text that is not empty and that the editor changed.
   */
  readonly notSendable: (
    typed: string,
    field: FieldDescriptionByType[Type],
  ) => Unsendable | undefined;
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
  /**
   * The name of the field the server makes a value of this one from, when a
   * new document is sent with this field empty: a slug is generated from
   * its source (ADR 0064). The form does not stop a new document for such
   * a field (ADR 0153), and a sentence with the place `{source}` names the
   * source by its label. `undefined` for a type the server fills from
   * nothing but a default.
   */
  readonly madeFrom: (field: FieldDescriptionByType[Type]) => string | undefined;
}
