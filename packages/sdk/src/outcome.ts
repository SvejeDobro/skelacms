/**
 * What a call of the admin client resolves to (plan repository, ADR 0134).
 *
 * A public outcome of the API is a value, never an exception: a refused
 * value and a conflict are part of the normal flow of a form, and the
 * compiler makes the caller handle each. Everything else is thrown as an
 * `SdkError`.
 */

export interface Done<Value> {
  readonly ok: true;
  readonly value: Value;
}

/** One thing that was wrong with a request, as the server named it. It never repeats a value. */
export interface RequestProblem {
  /** The field, for a problem of a write. */
  readonly field?: string;
  /**
   * Where the problem is, when it is at a field of the collection or in
   * the value of one (plan repository, ADR 0170): the name of the field,
   * which is `field`, then names of members and positions in a list,
   * counted from zero. A problem of a key that is no field has none.
   */
  readonly fieldPath?: readonly [string, ...(string | number)[]];
  /** The part of the request, for a problem of a query or of the request itself. */
  readonly path?: string;
  /** The locale, when the field is localized. */
  readonly locale?: string;
  /** The name of the rule: what a client chooses its own message by (ADR 0136). */
  readonly rule: string;
  /** In English, for a client that does not know the rule. */
  readonly message: string;
}

export interface ValidationFailed {
  readonly ok: false;
  readonly code: 'VALIDATION_FAILED';
  readonly problems: readonly RequestProblem[];
}

export interface VersionConflict {
  readonly ok: false;
  readonly code: 'VERSION_CONFLICT';
  /** The version the document has now. What changed is for the client to work out (ADR 0135). */
  readonly currentVersion: number;
}

export interface NotFound {
  readonly ok: false;
  readonly code: 'NOT_FOUND';
}

export interface UniqueViolation {
  readonly ok: false;
  readonly code: 'UNIQUE_VIOLATION';
  /** The field whose value another document holds, when the server names it. */
  readonly field?: string;
  readonly locale?: string;
  /** The fields whose values another document holds together: a constraint of the collection over several fields. */
  readonly fields?: readonly string[];
}

export type Failure = ValidationFailed | VersionConflict | NotFound | UniqueViolation;
export type OutcomeCode = Failure['code'];

/** A value, or one of the failures the call can end in. */
export type Outcome<Value, Codes extends OutcomeCode> =
  Done<Value> | Extract<Failure, { code: Codes }>;
