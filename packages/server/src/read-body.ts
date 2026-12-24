import { MAX_JSON_DEPTH, scanJsonText } from '@skelacms/json-text';
import { parse } from 'secure-json-parse';

import { refuse } from './problem.ts';

// The parser of the body of a request (plan repository, ADR 0175, 0178),
// for every route, REST and GraphQL. The framework has read the body and
// held it to the limit of its route before this is called.
//
// 1. The text is scanned once: how deep it nests, and whether each of its
//    numbers is read back as it was written.
// 2. It is parsed by the library the framework itself uses, with the
//    options the framework used: a key that reaches a prototype is refused
//    at every depth.
//
// Every refusal is `400` and `VALIDATION_FAILED` at the path `body`, and
// nothing of the body is repeated in it.
//
// A text the library refuses is one of two things, and the answer says
// which (ADR 0179): no JSON, or JSON with a key that reaches a prototype.
// Plain `JSON.parse` tells them apart, on the path of the error only; what
// it returns is dropped where it is made.

const SCAN_REFUSALS = {
  depth: `The body nests more than ${String(MAX_JSON_DEPTH)} levels deep.`,
  number:
    'A number in the body has more digits than a number can carry, or is too large for one. Write it with fewer digits, or as text.',
} as const;

/**
 * The value of a body that is JSON.
 *
 * @param text the body as the client sent it, within the limit of its route
 * @throws what `refuse` makes: for an empty body, a body that nests too deep, a number that is not read back as written, a text that is no JSON (rule `json`), and JSON the library refuses for `__proto__` or `constructor` as a key (rule `forbiddenKey`)
 */
export function readJsonBody(text: string): unknown {
  if (text.length === 0) throw refuse(400, 'body', 'json', 'The body is empty.');
  const refused = scanJsonText(text);
  if (refused !== undefined) throw refuse(400, 'body', refused, SCAN_REFUSALS[refused]);
  try {
    return parse(text, undefined, { protoAction: 'error', constructorAction: 'error' }) as unknown;
  } catch {
    if (isJson(text)) {
      throw refuse(400, 'body', 'forbiddenKey', 'The body holds a key that is never accepted.');
    }
    throw refuse(400, 'body', 'json', 'The body is not JSON.');
  }
}

/**
 * Whether a text the safe parser refused is JSON all the same, so that it
 * was refused for a key. The text passed the scan, so it nests at most 32
 * deep. The value is not kept: this answers one question.
 */
function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}
