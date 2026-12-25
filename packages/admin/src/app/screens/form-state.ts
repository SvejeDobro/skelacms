import type {
  AdminDocument,
  CollectionDescription,
  FieldDescription,
  RequestProblem,
} from '@skelacms/sdk';

import type { SentValue } from '../field-types/form-part.ts';
import { withFormPart } from '../field-types/form-parts.ts';
import type { KnownRule } from '../texts/texts.ts';

// What a form knows, as plain functions (plan repository, ADR 0058, 0097,
// 0135, 0136, 0154). A form holds every value as text, as the editor typed
// it: the empty text is "no value", which the API writes as null (0097),
// and the part of a field type turns a text into the value that is sent.

/** The values of a form, by the name of the field. */
export type FormValues = Readonly<Record<string, string>>;

/** The values a document has, as a form shows them: the empty text where it has none. */
export function valuesOf(
  document: AdminDocument | undefined,
  fields: readonly FieldDescription[],
): FormValues {
  return Object.fromEntries(
    fields.map((field) => {
      const value = document?.[field.name];
      return [
        field.name,
        value === undefined || value === null
          ? ''
          : withFormPart(field, (part, one) => part.asTyped(value, one)),
      ];
    }),
  );
}

/**
 * What a save sends: the fields whose value is not the one the document
 * was loaded with. A field that is left out stays as it is, and null takes
 * its value away (0058); the empty text is sent as null (0097).
 */
export function changesOf(base: FormValues, current: FormValues): Record<string, string | null> {
  const changes: Record<string, string | null> = {};
  for (const [name, value] of Object.entries(current)) {
    if (value !== (base[name] ?? '')) changes[name] = value === '' ? null : value;
  }
  return changes;
}

/**
 * The changes of a form as a save sends them: each text as the value of
 * its field type (a number for an integer, an object for money), and null as it is.
 */
export function sentOf(
  changes: Readonly<Record<string, string | null>>,
  fields: readonly FieldDescription[],
): Record<string, SentValue | null> {
  const byName = new Map(fields.map((field) => [field.name, field]));
  return Object.fromEntries(
    Object.entries(changes).map(([name, typed]) => {
      const field = byName.get(name);
      return [
        name,
        typed === null || field === undefined
          ? typed
          : withFormPart(field, (part, one) => part.asSent(typed, one)),
      ];
    }),
  );
}

/**
 * The one thing the browser stops a save for (0136): a field the server
 * requires on every save, empty, in the default locale.
 *
 * A new document is not stopped for a field the server will fill: one with
 * a default, which the description says with `hasDefault` and never with
 * the default itself (0153), or one its type generates (a slug, 0064).
 */
export function emptyRequired(
  collection: CollectionDescription,
  values: FormValues,
  locale: string,
  defaultLocale: string,
  operation: 'create' | 'update',
): string[] {
  if (locale !== defaultLocale) return [];
  return collection.fields
    .filter((field) => isRequiredOnSave(collection, field) && (values[field.name] ?? '') === '')
    .filter(
      (field) =>
        operation === 'update' ||
        !(field.hasDefault || withFormPart(field, (part, one) => part.madeFrom(one) !== undefined)),
    )
    .map((field) => field.name);
}

/**
 * What of the typed values the browser stops a save for besides an empty
 * required field (0166): by the name of the field, the rule its text
 * breaks and where in the value. Only a value the editor changed is asked about: one that was not
 * touched is not sent at all.
 */
export function notSendable(
  changes: Readonly<Record<string, string | null>>,
  fields: readonly FieldDescription[],
): { readonly field: string; readonly rule: KnownRule; readonly at: readonly string[] }[] {
  return fields.flatMap((field) => {
    const typed = changes[field.name];
    if (typed === undefined || typed === null) return [];
    const found = withFormPart(field, (part, one) => part.notSendable(typed, one));
    return found === undefined ? [] : [{ field: field.name, ...found }];
  });
}

/** Whether the server refuses a save without this field: `'always'`, or `true` in a collection without drafts (0059). */
export function isRequiredOnSave(
  collection: CollectionDescription,
  field: FieldDescription,
): boolean {
  return field.required === 'always' || (field.required && !collection.drafts);
}

/**
 * Whether a problem says that a field has no value in another language of
 * the content than the one being edited (plan repository, ADR 0191).
 */
export function isRequiredElsewhere(problem: RequestProblem, locale: string): boolean {
  return problem.rule === 'required' && problem.locale !== undefined && problem.locale !== locale;
}

export interface SortedProblems {
  /** By the name of a field the form shows. */
  readonly byField: ReadonlyMap<string, readonly RequestProblem[]>;
  /** Everything else: shown at the top of the form, never dropped (0136). */
  readonly elsewhere: readonly RequestProblem[];
}

/**
 * The problems of a refused save, each at its field. A problem of a field
 * the form does not show, of another locale than the form's, or of no
 * field at all goes to the top.
 *
 * One problem of another locale stays at its field, in the answer to a
 * save: a value that is required there (plan repository, ADR 0191). A
 * save in one language is refused while the default one has no value, and
 * the editor is told at the field what is missing where;
 * `isRequiredElsewhere` says which problem it is. A refused publish names
 * every locale that blocks it, at the top, as before.
 *
 * @param ofSave whether the problems are the answer to a save
 */
export function sortProblems(
  problems: readonly RequestProblem[],
  fields: readonly FieldDescription[],
  locale: string,
  ofSave = false,
): SortedProblems {
  const shown = new Set(fields.map((field) => field.name));
  const byField = new Map<string, RequestProblem[]>();
  const elsewhere: RequestProblem[] = [];
  for (const problem of problems) {
    const here =
      problem.locale === undefined ||
      problem.locale === locale ||
      (ofSave && isRequiredElsewhere(problem, locale));
    if (problem.field !== undefined && shown.has(problem.field) && here) {
      byField.set(problem.field, [...(byField.get(problem.field) ?? []), problem]);
    } else {
      elsewhere.push(problem);
    }
  }
  return { byField, elsewhere };
}
