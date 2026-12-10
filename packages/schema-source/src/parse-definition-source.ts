import ts from 'typescript';

/** The name of the function a definition file calls. */
export const DEFINE = 'defineCollection';

/**
 * The one module a definition file may import it from (plan repository,
 * ADR 0045). Tools read a definition from its text and take `defineCollection`
 * to return its argument unchanged. That holds for this module and cannot
 * be known for any other.
 */
export const DEFINE_MODULE = '@skelacms/core';

export interface ParsedDefinitionSource {
  readonly sourceFile: ts.SourceFile;
  /** Syntax errors only. No types are checked. */
  readonly syntaxErrors: readonly ts.Diagnostic[];
}

/**
 * Parses the text of a definition file with the TypeScript compiler, at the
 * version the workspace pins (plan repository, ADR 0043).
 */
export function parseDefinitionSource(text: string): ParsedDefinitionSource {
  const sourceFile = ts.createSourceFile(
    'definition.ts',
    text,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  // transpileModule reports syntax errors only. It checks no types.
  const syntaxErrors =
    ts.transpileModule(text, { reportDiagnostics: true, fileName: 'definition.ts' }).diagnostics ??
    [];
  return { sourceFile, syntaxErrors };
}

/** The declarations of a statement that are `name = defineCollection(...)`. */
export function definitionsIn(statement: ts.Statement): ts.VariableDeclaration[] {
  if (!ts.isVariableStatement(statement)) return [];
  return statement.declarationList.declarations.filter(
    (declaration) =>
      declaration.initializer !== undefined &&
      ts.isCallExpression(declaration.initializer) &&
      ts.isIdentifier(declaration.initializer.expression) &&
      declaration.initializer.expression.text === DEFINE,
  );
}
