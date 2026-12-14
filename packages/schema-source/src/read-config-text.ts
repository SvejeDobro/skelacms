import {
  CONFIG_PROBLEM_OWNER,
  type ConfigProblem,
  ERROR_CODES,
  type SourcePosition,
} from '@skelacms/core';
import ts from 'typescript';

import { DEFINE_MODULE, parseDefinitionSource } from './parse-definition-source.ts';
import { type Context, positionAt, readObject, report, shorten } from './read-literal.ts';

// The source check of the project configuration, and the reading of its
// value from its source (plan repository, ADR 0093). Nothing in the file
// runs: it is literals, read with the traversal that reads a definition,
// and the names of its collections, each bound by a relative import. This
// function follows no import and reads no file; it says which module each
// collection comes from, and the caller reads those files the same way.

/** The name of the function a configuration file calls. */
export const DEFINE_CONFIG = 'defineConfig';

const COLLECTIONS = 'collections';

/** A collection the configuration lists: the name an import binds, and the module it names. */
export interface ListedCollection {
  /** The imported name, which is also what the definition file must export. */
  readonly name: string;
  /** The module as it is written in the import: `./collections/articles/collection.ts`. */
  readonly specifier: string;
  /** Where the import is, for a message about it. */
  readonly position: SourcePosition;
}

export interface ConfigReading {
  /** The problems of the source check. Empty when the file is valid. */
  readonly problems: ConfigProblem[];
  /**
   * What the file passes to `defineConfig`, without `collections`.
   * `undefined` when there are problems. Not trusted further: the value check
   * comes next.
   */
  readonly settings: Readonly<Record<string, unknown>> | undefined;
  /**
   * The collections in the order the file lists them, `undefined` when the
   * file has no `collections` or has problems.
   */
  readonly collections: readonly ListedCollection[] | undefined;
  /** Where every key and every list element is, by path, so that the value check can point at the file. */
  readonly positions: ReadonlyMap<string, SourcePosition>;
}

interface Binding {
  readonly specifier: string;
  readonly position: SourcePosition;
  readonly statement: ts.ImportDeclaration;
}

const isRelative = (specifier: string): boolean =>
  specifier.startsWith('./') || specifier.startsWith('../');

/**
 * Runs the source check on a configuration file and, when it passes, gives
 * the configuration's value, read from the text.
 *
 * The file must consist of the import of `defineConfig` from
 * `@skelacms/core`, relative imports of definitions, and one
 * `export default defineConfig({ ... })` written with literals only, in
 * which `collections` lists the imported names. Every problem found is
 * returned, each with its position in the file.
 *
 * Nothing is read from disk, imported or executed.
 *
 * @param text     the content of the file
 * @param fileName the name to report positions under
 */
export function readConfigText(text: string, fileName: string): ConfigReading {
  const { sourceFile, syntaxErrors } = parseDefinitionSource(text);
  const problems: ConfigProblem[] = [];
  const positions = new Map<string, SourcePosition>();
  const nothing = { problems, settings: undefined, collections: undefined, positions };

  if (syntaxErrors.length > 0) {
    for (const diagnostic of syntaxErrors) {
      problems.push({
        collection: CONFIG_PROBLEM_OWNER,
        path: '',
        code: ERROR_CODES.CONFIG_SOURCE_SYNTAX_ERROR,
        message: `The file is not valid TypeScript: ${ts.flattenDiagnosticMessageText(diagnostic.messageText, ' ')}`,
        position: positionAt(sourceFile, fileName, diagnostic.start ?? 0),
      });
    }
    return nothing;
  }

  const bound = new Map<string, Binding>();
  const listed: ListedCollection[] = [];
  /** What stands for a listed collection in the value that is read; nothing else can be one of these. */
  const references = new Set<unknown>();
  const exports = sourceFile.statements.filter(
    (statement): statement is ts.ExportAssignment =>
      ts.isExportAssignment(statement) && statement.isExportEquals !== true,
  );
  const call = exports[0]?.expression;
  const argument = call !== undefined && ts.isCallExpression(call) ? call.arguments[0] : undefined;

  const context: Context = {
    sourceFile,
    fileName,
    collection: CONFIG_PROBLEM_OWNER,
    problems,
    positions,
    // A name is read in one place only: as an element of the list that is
    // the value of the key "collections" of the configuration itself.
    readReference: (node) => {
      const list = node.parent;
      const property = ts.isArrayLiteralExpression(list) ? list.parent : undefined;
      const isListed =
        property !== undefined &&
        ts.isPropertyAssignment(property) &&
        property.parent === argument &&
        (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
        property.name.text === COLLECTIONS;
      if (!isListed) return undefined;

      const binding = bound.get(node.text);
      if (binding === undefined) {
        report(
          context,
          node,
          COLLECTIONS,
          ERROR_CODES.CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION,
          `"${shorten(node.text)}" is not imported. Every element of "collections" is a name that a relative import of this file binds: import { articles } from './collections/articles/collection.ts'.`,
        );
        return { value: undefined };
      }
      listed.push({ name: node.text, specifier: binding.specifier, position: binding.position });
      const reference = { collection: node.text };
      references.add(reference);
      return { value: reference };
    },
  };

  const unexpected = (statement: ts.Node, message: string): void => {
    report(context, statement, '', ERROR_CODES.CONFIG_SOURCE_UNEXPECTED_STATEMENT, message);
  };
  const ALLOWED = `A configuration imports ${DEFINE_CONFIG} from '${DEFINE_MODULE}' and its definitions by a relative path, with plain names: import { articles } from './collections/articles/collection.ts'. Nothing else is imported, so nothing else runs when the configuration is loaded.`;

  let configImports = 0;

  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      const names = bindings !== undefined && ts.isNamedImports(bindings) ? bindings.elements : [];
      const isPlain =
        clause !== undefined &&
        clause.phaseModifier === undefined &&
        clause.name === undefined &&
        statement.attributes === undefined &&
        names.length > 0 &&
        names.every((name) => !name.isTypeOnly && name.propertyName === undefined);
      const specifier = ts.isStringLiteral(statement.moduleSpecifier)
        ? statement.moduleSpecifier.text
        : undefined;

      if (!isPlain || specifier === undefined) {
        unexpected(statement, ALLOWED);
        continue;
      }
      if (specifier === DEFINE_MODULE) {
        configImports += 1;
        if (names.length !== 1 || names[0]?.name.text !== DEFINE_CONFIG) {
          unexpected(
            statement,
            `The only thing a configuration imports from '${DEFINE_MODULE}' is ${DEFINE_CONFIG}: import { ${DEFINE_CONFIG} } from '${DEFINE_MODULE}'.`,
          );
        } else if (configImports > 1) {
          // Reading the text would not notice, but importing the file fails:
          // the same name cannot be imported twice.
          unexpected(statement, `${DEFINE_CONFIG} is imported twice. This is the second import.`);
        }
        continue;
      }
      if (!isRelative(specifier)) {
        unexpected(statement, `${ALLOWED} Found an import of "${shorten(specifier)}".`);
        continue;
      }
      for (const name of names) {
        if (name.name.text === DEFINE_CONFIG || bound.has(name.name.text)) {
          // Importing the file would fail, or would call something that is
          // not the defineConfig of the core.
          unexpected(
            name,
            name.name.text === DEFINE_CONFIG
              ? `${DEFINE_CONFIG} comes from '${DEFINE_MODULE}' only.`
              : `"${name.name.text}" is imported twice.`,
          );
          continue;
        }
        bound.set(name.name.text, {
          specifier,
          position: positionAt(sourceFile, fileName, statement.getStart(sourceFile)),
          statement,
        });
      }
      continue;
    }
    // The default exports were found above; they are judged after the imports.
    if (ts.isExportAssignment(statement) && statement.isExportEquals !== true) continue;
    unexpected(
      statement,
      `A configuration file contains its imports and "export default ${DEFINE_CONFIG}({ ... })", nothing else. Found "${shorten(statement.getText(sourceFile))}".`,
    );
  }

  const notAConfiguration = (node: ts.Node, message: string): void => {
    report(context, node, '', ERROR_CODES.CONFIG_SOURCE_NOT_A_CONFIGURATION, message);
  };
  const SHAPE = `"export default ${DEFINE_CONFIG}({ locales, defaultLocale, collections });"`;

  const [first, second] = exports;
  if (first === undefined) {
    notAConfiguration(sourceFile, `The file has no configuration. It must contain ${SHAPE}.`);
    return nothing;
  }
  if (second !== undefined) {
    notAConfiguration(second, 'A file has one default export. This is a second one.');
  }
  if (configImports === 0) {
    // Reading the text would not notice, but importing the file fails, or
    // calls a defineConfig that is not the one of the core.
    notAConfiguration(
      first,
      `The file does not import ${DEFINE_CONFIG}. It must start with "import { ${DEFINE_CONFIG} } from '${DEFINE_MODULE}'".`,
    );
  }

  if (
    call === undefined ||
    !ts.isCallExpression(call) ||
    !ts.isIdentifier(call.expression) ||
    call.expression.text !== DEFINE_CONFIG ||
    call.typeArguments !== undefined ||
    call.arguments.length !== 1 ||
    argument === undefined ||
    !ts.isObjectLiteralExpression(argument)
  ) {
    notAConfiguration(
      first,
      `The default export is a call of ${DEFINE_CONFIG} with one object, written out in place: ${SHAPE}.`,
    );
    return nothing;
  }

  const value = readObject(context, argument, '');

  // "collections" holds names and nothing else. A definition written out in
  // place, or a string, is not a file the tools and the builder can find.
  const collections = Object.hasOwn(value, COLLECTIONS) ? value[COLLECTIONS] : undefined;
  if (Object.hasOwn(value, COLLECTIONS) && problems.length === 0) {
    const elements = Array.isArray(collections) ? (collections as unknown[]) : undefined;
    const reportAt = (path: string, message: string): void => {
      const position = positions.get(path);
      problems.push({
        collection: CONFIG_PROBLEM_OWNER,
        path,
        code: ERROR_CODES.CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION,
        message,
        ...(position === undefined ? {} : { position }),
      });
    };
    if (elements === undefined) {
      reportAt(
        COLLECTIONS,
        '"collections" is a list of imported definitions, written out in place: collections: [articles].',
      );
    } else {
      elements.forEach((element, index) => {
        if (!references.has(element)) {
          reportAt(
            `${COLLECTIONS}[${index}]`,
            'Every element of "collections" is the name of an imported definition. A definition lives in a file of its own.',
          );
        }
      });
    }
  }

  // An import that is not listed would still run when the server loads the
  // configuration, and no tool would have read what it runs.
  const used = new Set(listed.map((collection) => collection.name));
  for (const [name, binding] of bound) {
    if (!used.has(name)) {
      unexpected(
        binding.statement,
        `"${name}" is imported and not listed in "collections". List it or remove the import.`,
      );
    }
  }

  if (problems.length > 0) return nothing;

  const settings = Object.fromEntries(Object.entries(value).filter(([key]) => key !== COLLECTIONS));
  return {
    problems,
    settings,
    collections: Object.hasOwn(value, COLLECTIONS) ? listed : undefined,
    positions,
  };
}
