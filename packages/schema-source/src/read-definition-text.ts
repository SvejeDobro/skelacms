import type { ConfigIssue } from '@skelacms/core';
import ts from 'typescript';

import { checkSourceText } from './check-source-text.ts';
import { definitionsIn, parseDefinitionSource } from './parse-definition-source.ts';

// Reading the value of a definition from its source (plan repository,
// ADR 0045).
//
// A file that passed the source check consists of literals only, so its
// value can be read from the syntax tree and nothing has to run. Tools get
// the definition this way; only the server imports the file. Both must
// arrive at the same value: the server compares the hash of what it
// imported with the hash in the schema lockfile, which a tool computed from
// what it read here (ADR 0041).
//
// So this file has to follow JavaScript exactly, for the forms the source
// check accepts and for no others.

/** A node the source check would have refused. Reaching one is a bug in this package. */
function unexpected(node: ts.Node): Error {
  return new Error(
    `The source check accepted a ${ts.SyntaxKind[node.kind]}, which cannot be read as a literal.`,
  );
}

function valueOf(node: ts.Expression): unknown {
  // The compiler gives the text of a string with its escapes resolved.
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;

  // And the text of a number in its plain decimal form, whichever way it
  // was written: "0x10" and "1_000" arrive as "16" and "1000".
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return -Number(node.operand.text);
  }

  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((element) => valueOf(element));
  }

  if (ts.isObjectLiteralExpression(node)) {
    const entries: [string, unknown][] = [];
    for (const property of node.properties) {
      if (
        !ts.isPropertyAssignment(property) ||
        !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
      ) {
        throw unexpected(property);
      }
      entries.push([property.name.text, valueOf(property.initializer)]);
    }
    // Object.fromEntries defines the keys in the order given, and JavaScript
    // then orders them as it does for an object literal: keys that look
    // like array indices first.
    return Object.fromEntries(entries);
  }

  throw unexpected(node);
}

export interface DefinitionReading {
  /** The issues of the source check. Empty when the file is valid. */
  readonly issues: ConfigIssue[];
  /**
   * What the file passes to `defineCollection`, which returns its argument
   * unchanged. `undefined` when there are issues. Not trusted further: the
   * value check comes next.
   */
  readonly definition: unknown;
}

/**
 * Runs the source check on a definition file and, when it passes, reads the
 * definition's value from the text.
 *
 * Nothing is read from disk, imported or executed.
 *
 * @param text     the content of the file
 * @param fileName the name to report positions under
 */
export function readDefinitionText(text: string, fileName: string): DefinitionReading {
  const issues = checkSourceText(text, fileName);
  if (issues.length > 0) return { issues, definition: undefined };

  const { sourceFile } = parseDefinitionSource(text);
  const call = sourceFile.statements.flatMap((statement) => definitionsIn(statement))[0]
    ?.initializer;
  const argument = call !== undefined && ts.isCallExpression(call) ? call.arguments[0] : undefined;
  if (argument === undefined) throw unexpected(sourceFile);

  return { issues: [], definition: valueOf(argument) };
}
