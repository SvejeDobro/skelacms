import {
  type ConfigProblem,
  ERROR_CODES,
  type ErrorCode,
  type SourcePosition,
} from '@skelacms/core';
import ts from 'typescript';

// The one traversal of a literal (plan repository, ADR 0041 and 0045). For
// every node it either returns the node's value or reports why the node is
// not a literal, so there is one list of accepted forms: what a check
// accepts is exactly what can be read, by construction. Definition files
// and the project configuration (ADR 0093) are both read with it.

/** What one reading of a file carries with it. */
export interface Context {
  readonly sourceFile: ts.SourceFile;
  readonly fileName: string;
  readonly collection: string;
  readonly problems: ConfigProblem[];
  /**
   * Reads a name that stands for a value, in a file that may have one. A
   * definition has none; a configuration names its collections (plan
   * repository, ADR 0093). It returns nothing for a name that is not
   * allowed where it stands, and the name is then reported like any other.
   */
  readonly readReference?: (node: ts.Identifier) => { readonly value: unknown } | undefined;
  /** When given, the position of every key and of every list element is recorded here, by path. */
  readonly positions?: Map<string, SourcePosition>;
}

export function positionAt(
  sourceFile: ts.SourceFile,
  fileName: string,
  offset: number,
): NonNullable<ConfigProblem['position']> {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);
  return { file: fileName, line: line + 1, column: character + 1 };
}

export function report(
  context: Context,
  node: ts.Node,
  path: string,
  code: ErrorCode,
  message: string,
): void {
  context.problems.push({
    collection: context.collection,
    path,
    code,
    message,
    position: positionAt(context.sourceFile, context.fileName, node.getStart(context.sourceFile)),
  });
}

export function shorten(text: string): string {
  const oneLine = text.replace(/\s+/g, ' ');
  return oneLine.length > 40 ? `${oneLine.slice(0, 37)}...` : oneLine;
}

/** Says in plain words what a piece of code is, for a message. */
function describe(context: Context, node: ts.Node): string {
  const text = node.getText(context.sourceFile);

  if (ts.isCallExpression(node) || ts.isNewExpression(node)) return 'a function call';
  if (ts.isIdentifier(node)) {
    return text === 'undefined'
      ? '"undefined"; leave the option out to give it no value'
      : `a reference to "${text}"`;
  }
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    return `a reference to "${text}"`;
  }
  if (ts.isTemplateExpression(node)) return 'a template string with an expression in it';
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return 'a function';
  if (ts.isBinaryExpression(node)) return 'a computed expression';
  if (ts.isConditionalExpression(node)) return 'a conditional expression';
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return 'a type assertion; "as const" is not needed in a definition';
  }
  if (ts.isRegularExpressionLiteral(node)) {
    return 'a regular expression; write a pattern as a string';
  }
  if (ts.isBigIntLiteral(node)) return 'a bigint';
  if (ts.isParenthesizedExpression(node)) return 'an expression in parentheses';
  return `"${shorten(text)}"`;
}

function join(path: string, key: string): string {
  return path === '' ? key : `${path}.${key}`;
}

function notALiteral(context: Context, node: ts.Node, path: string, found: string): void {
  report(
    context,
    node,
    path,
    ERROR_CODES.CONFIG_SOURCE_NOT_A_LITERAL,
    `A definition contains literals only: strings, numbers, true, false, null, lists and objects. Found ${found}.`,
  );
}

/** A number written as a whole number: no decimal point and no exponent, in any base. */
const WHOLE_NUMBER = /^(?:\d+|0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+)$/;

/**
 * @param literal the number as it is written, without its sign
 * @param value   the number it stands for, with its sign
 */
function readNumber(
  context: Context,
  node: ts.Node,
  literal: ts.NumericLiteral,
  value: number,
  path: string,
): number {
  if (!Number.isFinite(value)) {
    notALiteral(context, node, path, 'a number that is too large to store');
  } else if (
    WHOLE_NUMBER.test(literal.getText(context.sourceFile).replaceAll('_', '')) &&
    !Number.isSafeInteger(value)
  ) {
    // JavaScript would silently store a neighbouring number. A whole number
    // is meant exactly; with a decimal point or an exponent, rounding is
    // what the writer expects.
    notALiteral(
      context,
      node,
      path,
      `a whole number that cannot be stored exactly; the largest that can is ${Number.MAX_SAFE_INTEGER}`,
    );
  }
  return value;
}

/**
 * Reads the value of a literal, and of every value inside it.
 *
 * What is not a literal is reported, and `undefined` stands in its place.
 * The value as a whole is used only when nothing was reported.
 *
 * This has to follow JavaScript exactly: the server imports the same file,
 * and the hash in the schema lockfile is what shows that both arrive at the
 * same value.
 */
export function readValue(context: Context, node: ts.Expression, path: string): unknown {
  // The compiler gives the text of a string with its escapes resolved.
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (node.kind === ts.SyntaxKind.NullKeyword) return null;

  // And the text of a number in its plain decimal form, whichever way it
  // was written: "0x10" and "1_000" arrive as "16" and "1000".
  if (ts.isNumericLiteral(node)) {
    return readNumber(context, node, node, Number(node.text), path);
  }

  // A negative number is a minus sign in front of a number.
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    return readNumber(context, node, node.operand, -Number(node.operand.text), path);
  }

  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.map((element, index): unknown => {
      const elementPath = `${path}[${index}]`;
      context.positions?.set(
        elementPath,
        positionAt(context.sourceFile, context.fileName, element.getStart(context.sourceFile)),
      );
      if (ts.isSpreadElement(element)) {
        notALiteral(context, element, elementPath, 'a spread ("...")');
        return undefined;
      }
      if (ts.isOmittedExpression(element)) {
        notALiteral(context, element, elementPath, 'a gap in the list');
        return undefined;
      }
      return readValue(context, element, elementPath);
    });
  }

  if (ts.isObjectLiteralExpression(node)) {
    return readObject(context, node, path);
  }

  if (ts.isIdentifier(node)) {
    const reference = context.readReference?.(node);
    if (reference !== undefined) return reference.value;
  }

  notALiteral(context, node, path, describe(context, node));
  return undefined;
}

export function readObject(
  context: Context,
  node: ts.ObjectLiteralExpression,
  path: string,
): Record<string, unknown> {
  const seen = new Set<string>();
  const entries: [string, unknown][] = [];

  for (const property of node.properties) {
    if (ts.isSpreadAssignment(property)) {
      notALiteral(context, property, path, 'a spread ("...")');
      continue;
    }
    if (ts.isShorthandPropertyAssignment(property)) {
      const name = property.name.text;
      notALiteral(context, property, join(path, name), `a reference to "${name}"`);
      continue;
    }
    if (!ts.isPropertyAssignment(property)) {
      // Methods, getters and setters.
      notALiteral(context, property, path, 'a method or an accessor');
      continue;
    }

    const nameNode = property.name;
    if (!ts.isIdentifier(nameNode) && !ts.isStringLiteral(nameNode)) {
      notALiteral(
        context,
        nameNode,
        path,
        ts.isComputedPropertyName(nameNode)
          ? 'a computed key ("[...]")'
          : `the key ${nameNode.getText(context.sourceFile)}; write keys as names or strings`,
      );
      continue;
    }

    const key = nameNode.text;
    const propertyPath = join(path, key);
    context.positions?.set(
      propertyPath,
      positionAt(context.sourceFile, context.fileName, nameNode.getStart(context.sourceFile)),
    );

    if (key === '__proto__') {
      report(
        context,
        nameNode,
        propertyPath,
        ERROR_CODES.CONFIG_SOURCE_PROTO_KEY,
        'A "__proto__" key does not create an option. It changes the object itself, and no later check can see it. Remove it.',
      );
      continue;
    }

    if (seen.has(key)) {
      report(
        context,
        nameNode,
        propertyPath,
        ERROR_CODES.CONFIG_SOURCE_DUPLICATE_KEY,
        `"${key}" is written twice in this object. The second value would silently replace the first.`,
      );
    }
    seen.add(key);

    entries.push([key, readValue(context, property.initializer, propertyPath)]);
  }

  // Object.fromEntries defines the keys in the order given, and JavaScript
  // then orders them as it does for an object literal: keys that look like
  // array indices first.
  return Object.fromEntries(entries);
}
