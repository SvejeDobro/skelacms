import { MAX_JSON_VALUE_DEPTH } from '../schema/field-rules.ts';

import type { JsonValue } from './value-kind.ts';

/**
 * What a walk of a value of a json field found wrong with what is inside
 * it (plan repository, ADR 0174). In the order they are reported in when a
 * value breaks several. `tooLarge` is said by the walk only when it stops
 * early; the size itself is measured after it.
 */
export type JsonFault = 'type' | 'depth' | 'invalidText' | 'number';

const ORDER: readonly JsonFault[] = ['type', 'depth', 'invalidText', 'number'];

const isText = (text: string): boolean => !text.includes('\0') && text.isWellFormed();

/**
 * Walks a value once, with a stack of its own, and says the first rule it
 * breaks, in the fixed order: something that is no JSON (`type`), a depth
 * past 10, a string or a key that is no text, a number that is not finite
 * or is a whole number outside the safe range.
 *
 * **Without recursion, never below the depth it refuses, and never past
 * `maxNodes` nodes.** A hook or a script hands the data layer a value no
 * parser limited: the depth of a value must not be the depth of the stack,
 * and one object held in a thousand places at each of ten levels is a
 * thousand to the tenth nodes behind a few bytes of memory. Every node of
 * a value is at least one byte of its JSON text, so a value of more nodes
 * than the limit of bytes of its field is too large without being written
 * out: the walk stops there and says `tooLarge`, whatever else it found.
 * The count is taken before the nodes of a list or an object are put on
 * the stack, so a list of a billion places is refused by its length.
 *
 * A value that holds itself is always deeper than the limit or larger
 * than it, so the walk ends for it too, and `JSON.stringify` is never
 * given one.
 *
 * It reads own enumerable keys only and assigns nothing. The object or
 * list at the top has the depth 1.
 */
export function jsonFault(value: JsonValue, maxNodes: number): JsonFault | 'tooLarge' | undefined {
  const found = new Set<JsonFault>();
  const pending: { readonly node: unknown; readonly depth: number }[] = [{ node: value, depth: 1 }];
  let nodes = 1;
  while (pending.length > 0) {
    const next = pending.pop();
    if (next === undefined) break;
    const { node, depth } = next;
    if (node === null || typeof node === 'boolean') continue;
    if (typeof node === 'string') {
      if (!isText(node)) found.add('invalidText');
      continue;
    }
    if (typeof node === 'number') {
      // A number that is not finite is written back as null, and a whole
      // number past 2^53 is another whole number (ADR 0151).
      if (!Number.isFinite(node) || (Number.isInteger(node) && !Number.isSafeInteger(node))) {
        found.add('number');
      }
      continue;
    }
    if (typeof node !== 'object') {
      // undefined, a bigint, a function, a symbol: nothing of JSON.
      found.add('type');
      continue;
    }
    if (depth > MAX_JSON_VALUE_DEPTH) {
      found.add('depth');
      continue;
    }
    if (Array.isArray(node)) {
      nodes += node.length;
      if (nodes > maxNodes) return 'tooLarge';
      for (let index = 0; index < node.length; index += 1) {
        // A place nothing was put in is read as undefined, which is no JSON.
        pending.push({ node: (node as unknown[])[index], depth: depth + 1 });
      }
      continue;
    }
    const prototype: unknown = Object.getPrototypeOf(node);
    if (prototype !== Object.prototype && prototype !== null) {
      // A date, a map, an instance of a class: `JSON.stringify` would ask it what it is.
      found.add('type');
      continue;
    }
    if (
      Object.getOwnPropertySymbols(node).length > 0 ||
      typeof (node as { toJSON?: unknown }).toJSON === 'function'
    ) {
      found.add('type');
      continue;
    }
    const keys = Object.keys(node);
    nodes += keys.length;
    if (nodes > maxNodes) return 'tooLarge';
    for (const key of keys) {
      if (!isText(key)) found.add('invalidText');
      pending.push({ node: (node as Record<string, unknown>)[key], depth: depth + 1 });
    }
  }
  return ORDER.find((fault) => found.has(fault));
}

/**
 * The JSON text of a value, with no spaces: what its size is measured on
 * and what a statement is given (ADR 0174). The value passed `jsonFault`,
 * so nothing in it answers for itself and its depth is known.
 */
export function jsonText(value: JsonValue): string {
  return JSON.stringify(value);
}

/** The size of a JSON text as the limit of a field counts it: its UTF-8 bytes. */
export function jsonBytes(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/**
 * The value of a json column, from the text the statement read it as.
 * **The one place a stored value is parsed.**
 *
 * @throws TypeError when the column holds what no value of the field is: the constraint of the column forbids it
 */
export function jsonFromText(text: string): JsonValue {
  const value: unknown = JSON.parse(text);
  if (typeof value !== 'object' || value === null) {
    throw new TypeError('The database returned a json value that is no object and no list.');
  }
  return value as JsonValue;
}
