import { type ConfigIssue, ERROR_CODES, type ErrorCode } from '@skelacms/core';
import ts from 'typescript';

// The source check of the config validator (plan repository, ADR 0041).
//
// A collection definition must be written with literals only, so that the
// schema builder can edit the file. Once a file is imported, a computed value
// and a literal look the same, so this rule is checked on the source text.
//
// The parser is the TypeScript compiler itself, at the version the workspace
// pins, so the check reads a definition exactly as the type checker that
// compiles it does. Nothing of the compiler appears in this package's public
// API: the functions take text and return issues.

const DEFINE = 'defineCollection';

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

function checkNumber(context: Context, node: ts.Node, value: number, path: string): void {
  if (!Number.isFinite(value)) {
    notALiteral(context, node, path, 'a number that is too large to store');
  }
}

/** Checks that a value is a literal, and every value inside it. */
function checkValue(context: Context, node: ts.Expression, path: string): void {
  if (
    ts.isStringLiteral(node) ||
    ts.isNoSubstitutionTemplateLiteral(node) ||
    node.kind === ts.SyntaxKind.TrueKeyword ||
    node.kind === ts.SyntaxKind.FalseKeyword ||
    node.kind === ts.SyntaxKind.NullKeyword
  ) {
    return;
  }

  if (ts.isNumericLiteral(node)) {
    checkNumber(context, node, Number(node.text), path);
    return;
  }

  // A negative number is a minus sign in front of a number.
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(node.operand)
  ) {
    checkNumber(context, node, -Number(node.operand.text), path);
    return;
  }

  if (ts.isArrayLiteralExpression(node)) {
    node.elements.forEach((element, index) => {
      const elementPath = `${path}[${index}]`;
      if (ts.isSpreadElement(element)) {
        notALiteral(context, element, elementPath, 'a spread ("...")');
      } else if (ts.isOmittedExpression(element)) {
        notALiteral(context, element, elementPath, 'a gap in the list');
      } else {
        checkValue(context, element, elementPath);
      }
    });
    return;
  }

  if (ts.isObjectLiteralExpression(node)) {
    checkObject(context, node, path);
    return;
  }

  notALiteral(context, node, path, describe(context, node));
}

function checkObject(context: Context, node: ts.ObjectLiteralExpression, path: string): void {
  const seen = new Set<string>();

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

    checkValue(context, property.initializer, propertyPath);
  }
}

/** The declarations of a statement that are `name = defineCollection(...)`. */
function definitionsIn(statement: ts.Statement): ts.VariableDeclaration[] {
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.filter(
    (declaration) =>
      declaration.initializer !== undefined &&
      ts.isCallExpression(declaration.initializer) &&
      ts.isIdentifier(declaration.initializer.expression) &&
      declaration.initializer.expression.text === DEFINE,
  );
}

/** Finds the `name` of the collection in its definition, when it is a plain string. */
function readName(argument: ts.Expression | undefined): string | undefined {
  if (argument === undefined || !ts.isObjectLiteralExpression(argument)) return undefined;
  for (const property of argument.properties) {
    if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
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
    only.name.text === DEFINE;

  if (!isTheOneImport) {
    report(
      context,
      statement,
      '',
      ERROR_CODES.CONFIG_SOURCE_UNEXPECTED_STATEMENT,
      `The only import a definition file may have is "import { ${DEFINE} } from '...'". A definition cannot use values from other files.`,
    );
  }
}

/**
 * Checks the source of one collection definition file.
 *
 * The file must consist of an import of `defineCollection` and one exported
 * constant that is a call of it with a single object, written with literals
 * only. Returns every issue found, each with its position in the file. An
 * empty array means the file is valid.
 *
 * Nothing is read from disk and nothing is executed.
 *
 * @param text     the content of the file
 * @param fileName the name to report positions under
 */
export function checkSourceText(text: string, fileName: string): ConfigIssue[] {
  const sourceFile = ts.createSourceFile(
    'definition.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const fallbackName = `(${fileName})`;
  const issues: ConfigIssue[] = [];

  // transpileModule reports syntax errors only. It checks no types.
  const syntaxErrors =
    ts.transpileModule(text, { reportDiagnostics: true, fileName: 'definition.ts' }).diagnostics ??
    [];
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
    return issues;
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

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      checkImport(context, statement);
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

  if (definition === undefined || call === undefined) {
    report(
      context,
      sourceFile,
      '',
      ERROR_CODES.CONFIG_SOURCE_NOT_A_DEFINITION,
      `The file has no definition. It must contain "export const name = ${DEFINE}({ ... });".`,
    );
    return issues;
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
    return issues;
  }

  checkObject(context, argument, '');
  return issues;
}
