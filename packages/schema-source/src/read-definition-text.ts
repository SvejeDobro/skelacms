import { type ConfigProblem, ERROR_CODES } from '@skelacms/core';
import ts from 'typescript';

import {
  DEFINE,
  DEFINE_MODULE,
  definitionsIn,
  parseDefinitionSource,
} from './parse-definition-source.ts';
import { type Context, positionAt, readObject, report, shorten } from './read-literal.ts';

// The source check of the config validator, and the reading of a
// definition's value from its source (plan repository, ADR 0041 and 0045).
//
// They are one traversal, the one in read-literal.ts: what the check accepts
// is exactly what can be read, by construction. The check is that traversal
// with the value thrown away.
//
// A collection definition must be written with literals only, so that the
// schema builder can edit the file. Once a file is imported, a computed value
// and a literal look the same, so this rule is checked on the source text.
//
// The parser is the TypeScript compiler itself, at the version the workspace
// pins, so the check reads a definition exactly as the type checker that
// compiles it does. Nothing of the compiler appears in this package's public
// API: the functions take text and return problems.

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
  /** The problems of the source check. Empty when the file is valid. */
  readonly problems: ConfigProblem[];
  /**
   * What the file passes to `defineCollection`, which returns its argument
   * unchanged. `undefined` when there are problems. Not trusted further: the
   * value check comes next.
   */
  readonly definition: unknown;
  /**
   * The name of the exported constant, which is what another file imports
   * the definition by. `undefined` when the file has no definition.
   */
  readonly exportName: string | undefined;
}

/**
 * Runs the source check on a definition file and, when it passes, gives the
 * definition's value, read from the text.
 *
 * The file must consist of the import of `defineCollection` from
 * `@skelacms/core` and one exported constant that is a call of it with a
 * single object, written with literals only. Every problem found is returned,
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
  const problems: ConfigProblem[] = [];

  if (syntaxErrors.length > 0) {
    for (const diagnostic of syntaxErrors) {
      problems.push({
        collection: fallbackName,
        path: '',
        code: ERROR_CODES.CONFIG_SOURCE_SYNTAX_ERROR,
        message: `The file is not valid TypeScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
        position: positionAt(sourceFile, fileName, diagnostic.start ?? 0),
      });
    }
    return { problems, definition: undefined, exportName: undefined };
  }

  // Find the definition first, so that every problem can name its collection.
  const definitions = sourceFile.statements.flatMap((statement) => definitionsIn(statement));
  const definition = definitions[0];
  const call =
    definition?.initializer !== undefined && ts.isCallExpression(definition.initializer)
      ? definition.initializer
      : undefined;
  const argument = call?.arguments[0];
  const exportName =
    definition !== undefined && ts.isIdentifier(definition.name) ? definition.name.text : undefined;

  const context: Context = {
    sourceFile,
    fileName,
    collection: readName(argument) ?? fallbackName,
    problems,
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
    return { problems, definition: undefined, exportName };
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
    return { problems, definition: undefined, exportName };
  }

  const value = readObject(context, argument, '');
  // A value with a hole in it is no value.
  return { problems, definition: problems.length === 0 ? value : undefined, exportName };
}
