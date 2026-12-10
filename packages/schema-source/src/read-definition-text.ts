import { type ConfigIssue, ERROR_CODES, type ErrorCode } from '@skelacms/core';
import ts from 'typescript';

import {
  DEFINE,
  DEFINE_MODULE,
  definitionsIn,
  parseDefinitionSource,
} from './parse-definition-source.ts';

// The source check of the config validator, and the reading of a
// definition's value from its source (plan repository, ADR 0041 and 0045).
//
// They are one traversal. For every node it either returns the node's value
// or reports why the node is not a literal, so there is one list of accepted
// forms: what the check accepts is exactly what can be read, by
// construction. The check is this traversal with the value thrown away.
//
// A collection definition must be written with literals only, so that the
// schema builder can edit the file. Once a file is imported, a computed value
// and a literal look the same, so this rule is checked on the source text.
//
// The parser is the TypeScript compiler itself, at the version the workspace
// pins, so the check reads a definition exactly as the type checker that
// compiles it does. Nothing of the compiler appears in this package's public
// API: the functions take text and return issues.

interface Context {
  readonly sourceFile: ts.SourceFile;
  readonly fileName: string;
  readonly collection: string;
  readonly issues: ConfigIssue[];
}

function positionAt(
  sourceFile: ts.SourceFile,
  fileName: string,
  offset: number,
): NonNullable<ConfigIssue['position']> {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(offset);
  return { file: fileName, line: line + 1, column: character + 1 };
}

function report(
  context: Context,
  node: ts.Node,
  path: string,
  code: ErrorCode,
  message: string,
): void {
  context.issues.push({
    collection: context.collection,
    path,
    code,
    message,
    position: positionAt(context.sourceFile, context.fileName, node.getStart(context.sourceFile)),
  });
}

function shorten(text: string): string {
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
function readValue(context: Context, node: ts.Expression, path: string): unknown {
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

  notALiteral(context, node, path, describe(context, node));
  return undefined;
}

function readObject(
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

/** Finds the `name` of the collection in its definition, when it is a plain string. */
function readName(argument: ts.Expression | undefined): string | undefined {
  if (argument === undefined || !ts.isObjectLiteralExpression(argument)) return undefined;
  for (const property of argument.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      property.name.text === 'name' &&
      ts.isStringLiteral(property.initializer)
    ) {
      return property.initializer.text;
    }
  }
  return undefined;
}

function isExportedConst(statement: ts.VariableStatement): boolean {
  const exported =
    statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
  const isConst = (statement.declarationList.flags & ts.NodeFlags.Const) !== 0;
  return exported && isConst && statement.declarationList.declarations.length === 1;
}

function checkImport(context: Context, statement: ts.ImportDeclaration): void {
  const clause = statement.importClause;
  const bindings = clause?.namedBindings;
  const names = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
  const only = names[0];

  const isTheOneImport =
    clause !== undefined &&
    clause.phaseModifier === undefined &&
    clause.name === undefined &&
    names.length === 1 &&
    only !== undefined &&
    !only.isTypeOnly &&
    only.propertyName === undefined &&
    only.name.text === DEFINE &&
    ts.isStringLiteral(statement.moduleSpecifier) &&
    statement.moduleSpecifier.text === DEFINE_MODULE;

  if (!isTheOneImport) {
    report(
      context,
      statement,
      '',
      ERROR_CODES.CONFIG_SOURCE_UNEXPECTED_STATEMENT,
      `The only import a definition file may have is "import { ${DEFINE} } from '${DEFINE_MODULE}'". A definition cannot use values from other files, and ${DEFINE} must be the one from ${DEFINE_MODULE}.`,
    );
  }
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
 * Runs the source check on a definition file and, when it passes, gives the
 * definition's value, read from the text.
 *
 * The file must consist of the import of `defineCollection` from
 * `@skelacms/core` and one exported constant that is a call of it with a
 * single object, written with literals only. Every issue found is returned,
 * each with its position in the file.
 *
 * Nothing is read from disk, imported or executed.
 *
 * @param text     the content of the file
 * @param fileName the name to report positions under
 */
export function readDefinitionText(text: string, fileName: string): DefinitionReading {
  const { sourceFile, syntaxErrors } = parseDefinitionSource(text);
  const fallbackName = `(${fileName})`;
  const issues: ConfigIssue[] = [];

  if (syntaxErrors.length > 0) {
    for (const diagnostic of syntaxErrors) {
      issues.push({
        collection: fallbackName,
        path: '',
        code: ERROR_CODES.CONFIG_SOURCE_SYNTAX_ERROR,
        message: `The file is not valid TypeScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
        position: positionAt(sourceFile, fileName, diagnostic.start ?? 0),
      });
    }
    return { issues, definition: undefined };
  }

  // Find the definition first, so that every issue can name its collection.
  const definitions = sourceFile.statements.flatMap((statement) => definitionsIn(statement));
  const definition = definitions[0];
  const call =
    definition?.initializer !== undefined && ts.isCallExpression(definition.initializer)
      ? definition.initializer
      : undefined;
  const argument = call?.arguments[0];

  const context: Context = {
    sourceFile,
    fileName,
    collection: readName(argument) ?? fallbackName,
    issues,
  };

  let imports = 0;
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      imports += 1;
      if (imports === 1) {
        checkImport(context, statement);
      } else {
        // Reading the text would not notice, but importing the file fails:
        // the same name cannot be imported twice.
        report(
          context,
          statement,
          '',
          ERROR_CODES.CONFIG_SOURCE_UNEXPECTED_STATEMENT,
          `A definition file has exactly one import, "import { ${DEFINE} } from '${DEFINE_MODULE}'". This is a second one.`,
        );
      }
      continue;
    }
    if (
      ts.isVariableStatement(statement) &&
      definition !== undefined &&
      statement.declarationList.declarations.includes(definition)
    ) {
      if (!isExportedConst(statement)) {
        report(
          context,
          statement,
          '',
          ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
          `The definition must be one exported constant: "export const ${definition.name.getText(sourceFile)} = ${DEFINE}({ ... });".`,
        );
      }
      continue;
    }
    report(
      context,
      statement,
      '',
      ERROR_CODES.CONFIG_SOURCE_UNEXPECTED_STATEMENT,
      `A definition file contains the import of ${DEFINE} and one exported definition, nothing else. Found "${shorten(statement.getText(sourceFile))}". Hooks and access control belong in their own files.`,
    );
  }

  if (imports === 0 && definition !== undefined) {
    // Reading the text would not notice, but importing the file fails:
    // nothing in it says what defineCollection is.
    report(
      context,
      definition,
      '',
      ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
      `The file does not import ${DEFINE}. It must start with "import { ${DEFINE} } from '${DEFINE_MODULE}'".`,
    );
  }

  if (definition === undefined || call === undefined) {
    report(
      context,
      sourceFile,
      '',
      ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
      `The file has no definition. It must contain "export const name = ${DEFINE}({ ... });".`,
    );
    return { issues, definition: undefined };
  }

  const second = definitions[1];
  if (second !== undefined) {
    report(
      context,
      second,
      '',
      ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
      'A file defines one collection. Move the second definition into a file of its own.',
    );
  }

  if (
    call.arguments.length !== 1 ||
    argument === undefined ||
    !ts.isObjectLiteralExpression(argument)
  ) {
    report(
      context,
      argument ?? call,
      '',
      ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
      `${DEFINE} takes one argument, an object written out in place: ${DEFINE}({ ... }).`,
    );
    return { issues, definition: undefined };
  }

  const value = readObject(context, argument, '');
  // A value with a hole in it is no value.
  return { issues, definition: issues.length === 0 ? value : undefined };
}
