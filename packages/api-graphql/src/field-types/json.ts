import { isReadBackAsWritten } from '@skelacms/json-text';
import { GraphQLError, GraphQLScalarType, Kind, type ValueNode } from 'graphql';

import type { GraphqlPart } from './graphql-part.ts';

// The scalar `JSON` (plan repository, ADR 0151, 0176), written here with
// no library.
//
// **A value comes one way: a variable is the whole value or no part of
// it.** A variable was read by the parser of the body, which holds the
// rule of a number on its text (ADR 0175); it is handed on as it is. A
// literal of the document is read here, whole, and refused while it is
// read for what a variable could not have brought: a variable inside it, a
// bare word, one of the three keys, a depth past 10 and a number that is
// not read back as its token was written. Everything else, and what is not
// an object or a list at the top, the data layer judges, with one answer
// for both ways in (ADR 0174).
//
// Security-critical: a refusal says its reason in fixed words and repeats
// nothing of the literal (ADR 0167).

/** Why a literal is no value of the scalar. A closed list. */
export type JsonLiteralFault = 'variable' | 'word' | 'forbiddenKey' | 'depth' | 'number';

/** Each reason in words, to follow "is not a value of the type "JSON": ". They hold nothing a client wrote. */
export const JSON_LITERAL_FAULTS: Readonly<Record<JsonLiteralFault, string>> = {
  variable: 'a variable is the whole value or no part of it',
  word: 'a word without quotes is no JSON',
  forbiddenKey: 'it holds a key that is never accepted',
  depth: 'it nests deeper than 10 levels',
  number: 'it holds a number that would not be read back as it was written',
};

/** The key, in the extensions of an error, under which the scalar says its reason to this package. It never leaves the process. */
const FAULT = 'skelacmsJsonLiteralFault';

/** The reason the scalar refused a literal with, when an error is its refusal. */
export function jsonLiteralFaultOf(error: GraphQLError): JsonLiteralFault | undefined {
  const fault: unknown = error.extensions[FAULT];
  return typeof fault === 'string' && Object.hasOwn(JSON_LITERAL_FAULTS, fault)
    ? (fault as JsonLiteralFault)
    : undefined;
}

const MAX_DEPTH = 10;
const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

class Refused extends Error {
  readonly fault: JsonLiteralFault;
  constructor(fault: JsonLiteralFault) {
    super(JSON_LITERAL_FAULTS[fault]);
    this.fault = fault;
  }
}

/**
 * The plain value of a literal. `depth` is the depth of `node` when it is
 * an object or a list: the one at the top is 1. It calls itself, and never
 * deeper than the limit: a container past it is refused before it is
 * entered.
 */
function valueOf(node: ValueNode, depth: number): unknown {
  switch (node.kind) {
    case Kind.NULL:
      return null;
    case Kind.STRING:
    case Kind.BOOLEAN:
      return node.value;
    case Kind.INT:
    case Kind.FLOAT:
      // The token is text, as the number of a body is to its scan (ADR 0175).
      if (!isReadBackAsWritten(node.value)) throw new Refused('number');
      return Number(node.value);
    case Kind.VARIABLE:
      throw new Refused('variable');
    case Kind.ENUM:
      throw new Refused('word');
    case Kind.LIST:
      if (depth > MAX_DEPTH) throw new Refused('depth');
      return node.values.map((item) => valueOf(item, depth + 1));
    case Kind.OBJECT: {
      if (depth > MAX_DEPTH) throw new Refused('depth');
      const value: Record<string, unknown> = {};
      for (const field of node.fields) {
        const key = field.name.value;
        // Before it is assigned: `__proto__` set on an object is no key.
        if (FORBIDDEN_KEYS.includes(key)) throw new Refused('forbiddenKey');
        value[key] = valueOf(field.value, depth + 1);
      }
      return value;
    }
  }
}

export const jsonScalar = new GraphQLScalarType<unknown, unknown>({
  name: 'JSON',
  description:
    'A JSON object or a JSON list, with anything of JSON inside. A variable is the whole value. All of it is published unless its field is private.',
  // As the data layer read it.
  serialize: (value) => value,
  // A variable: the parser of the body made it, and the data layer judges it.
  parseValue: (value) => value,
  parseLiteral: (node) => {
    try {
      return valueOf(node, 1);
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      throw new GraphQLError(
        `A value written in the document is no JSON value: ${error.message}.`,
        {
          nodes: [node],
          extensions: { [FAULT]: error.fault },
        },
      );
    }
  },
});

export const jsonGraphql: GraphqlPart = { value: jsonScalar };
