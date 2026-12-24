import { scanJsonText } from '@skelacms/json-text';

import type { SentValue, Unsendable } from './form-part.ts';

// The text of a json field in the form (plan repository, ADR 0177, 0178).
// The form keeps what the editor typed; a save sends the value the text
// parses to. The browser stops a save for what the text itself says, and
// no more: a text that is no JSON, a number that would be saved as another
// number, and a text nested deeper than any body may be (ADR 0179).
// Everything else the server judges (ADR 0136).

/** A stored value as the control shows it: written out, with two spaces of indent. */
export function jsonAsTyped(value: unknown): string {
  return typeof value === 'object' && value !== null ? JSON.stringify(value, null, 2) : '';
}

/** Whether a text is spaces alone, which is "no value" as the empty text is (ADR 0177). */
export function isBlank(text: string): boolean {
  return text.trim() === '';
}

/**
 * What the browser stops a save of a typed text for.
 *
 * **The number first, by the text and by the same function the server
 * uses** (`scanJsonText`): the parser of a browser turns `1e400` into
 * infinity, which would then be sent as `null`, and a whole number past
 * 2^53 into another number, without a word. A text that is no JSON and
 * holds such a number is answered about the number, as the server answers.
 */
export function jsonNotSendable(typed: string): Unsendable | undefined {
  const scanned = scanJsonText(typed);
  if (scanned === 'number') return { rule: 'jsonNumber', at: [] };
  // Deeper than any body may nest (ADR 0178, 0179): the server would answer
  // at the body, at no field. The same function says so here, at the field.
  if (scanned === 'depth') return { rule: 'jsonDepth', at: [] };
  try {
    JSON.parse(typed);
  } catch {
    return { rule: 'jsonSyntax', at: [] };
  }
  return undefined;
}

/**
 * The value a typed text is sent as. Called with a text that passed
 * `jsonNotSendable`; one that did not is sent as the text it is, and the
 * server answers that a text is no value of the field.
 */
export function jsonAsSent(typed: string): SentValue {
  let value: unknown;
  try {
    value = JSON.parse(typed);
  } catch {
    return typed;
  }
  // The text `null` is no way to empty the field: the empty text is. It is
  // sent as the text it is, and refused as one.
  if (value === null) return typed;
  if (typeof value === 'object') {
    return Array.isArray(value)
      ? (value as readonly unknown[])
      : (value as Record<string, unknown>);
  }
  // A string, a number, true or false at the top: sent as it is, for the server to refuse.
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : typed;
}
