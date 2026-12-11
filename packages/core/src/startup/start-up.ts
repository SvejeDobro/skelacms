import { OWNER_URL_VARIABLE } from '../data/bootstrap-database.ts';
import {
  ADMIN_URL_VARIABLE,
  connectionProblems,
  DELIVERY_URL_VARIABLE,
} from '../data/check-server-connections.ts';
import { type DatabaseSettings, readDatabaseSettings } from '../data/database-settings.ts';
import {
  type AdminHandle,
  type Database,
  type DatabaseHandle,
  type DatabaseOptions,
  type DeliveryHandle,
  openAdminPool,
  type PoolConnection,
  type OpenedPool,
  openDeliveryPool,
} from '../data/database.ts';
import { compareCatalog } from '../data/migrations/compare-catalog.ts';
import { readMigrations } from '../data/migrations/migration-file.ts';
import { readCatalog } from '../data/migrations/read-catalog.ts';
import { type MigrateResult, runMigrations } from '../data/migrations/run-migrations.ts';
import { hashStorageModel } from '../data/migrations/storage-hash.ts';
import { buildStorageModel } from '../data/migrations/storage-model.ts';
import { type DatabaseAddress, parseConnectionString } from '../data/parse-connection-string.ts';
import { checkServerVersion } from '../data/server-version.ts';
import { isPlainObject } from '../data/shown-key.ts';
import { CmsError } from '../errors/cms-error.ts';
import { ERROR_CODES } from '../errors/error-codes.ts';
import type { CollectionDefinition } from '../schema/collection-definition.ts';
import { checkSchemaLock } from '../schema/lockfile/check-schema-lock.ts';
import type { ProjectConfig } from '../schema/project-config.ts';
import { checkShape } from '../schema/validation/check-shape.ts';
import type { ConfigIssue } from '../schema/validation/config-issue.ts';
import { validateCollections } from '../schema/validation/validate-collections.ts';
import { validateConfig } from '../schema/validation/validate-config.ts';
import { readEnvironment, type ServerEnvironment } from './read-environment.ts';
import {
  brokenTlsProblems,
  collationProblems,
  EMPTY_STORAGE_HASH,
  limitProblems,
  recordedStorageHash,
  sessionIsEncrypted,
  type StartupProblem,
  storageHashProblems,
  weakTlsProblems,
} from './startup-checks.ts';

// What the server does before it listens (plan repository, ADR 0098), in
// the order of that ADR. Everything that needs no database comes first, so
// a broken definition is reported without a connection. Nothing is
// repaired: no step changes the database or a file, except migrating.

/**
 * The steps, in the order they run. The step about TLS is the one ADR
 * 0104 adds, "after the pools connect".
 */
export const STARTUP_STEPS = [
  'environment',
  'definitions',
  'lockfile',
  'connect',
  'tls',
  'migrate',
  'connections',
  'limits',
  'storageHash',
  'catalog',
  'collations',
  'collationVersions',
] as const;

export type StartupStep = (typeof STARTUP_STEPS)[number];

const IN_WORDS: Readonly<Record<StartupStep, string>> = {
  environment: 'the environment and the configuration',
  definitions: 'the definitions',
  lockfile: 'the definitions against the schema lockfile',
  connect: 'connecting to the database',
  tls: 'TLS to the database',
  migrate: 'migrating',
  connections: "the server's own connections",
  limits: 'the timeouts of the pools',
  storageHash: 'the storage hash',
  catalog: 'the database against the definitions',
  collations: 'the collations of the locales',
  collationVersions: 'the versions of the collations',
};

/** A problem that did not stop the server. One line of the log each, with the text a refusal would have. */
export interface StartupWarning extends StartupProblem {
  readonly step: StartupStep;
}

export interface StartupInput {
  /**
   * The variables of the environment. Passed in: the entry file of the
   * server is the place that touches `process.env`. Read here are
   * `SKELACMS_ENV`, `SKELACMS_MIGRATE_ON_START`, the two settings of
   * `readDatabaseSettings`, `DATABASE_ADMIN_URL`, `DATABASE_DELIVERY_URL`
   * and, only when the server migrates, `DATABASE_OWNER_URL`.
   */
  readonly variables: Readonly<Record<string, string | undefined>>;
  /** What `skelacms.config.ts` exports, as the server imported it. Not trusted: it is checked here. */
  readonly config: unknown;
  /** The content of `schema.lock.json` next to the configuration, or `undefined` when there is no such file. */
  readonly lockfileText: string | undefined;
  /**
   * Reads the name and the content of every file in the migrations
   * directory. Called only when the server migrates at startup: a server
   * that does not, needs no migration files (ADR 0052).
   */
  readonly readMigrationFiles: () => Promise<
    readonly { readonly name: string; readonly content: string }[]
  >;
  /** Called once per problem that does not stop the server. */
  readonly warn: (warning: StartupWarning) => void;
  /** For tests: fewer connections, or shorter limits. Limits can never be lengthened. */
  readonly pools?: { readonly admin?: DatabaseOptions; readonly delivery?: DatabaseOptions };
}

/** A server that may listen: every step passed, or warned where a warning is allowed. */
export interface StartedServer {
  readonly environment: ServerEnvironment;
  /** The configuration, checked. */
  readonly config: ProjectConfig;
  readonly admin: Database<AdminHandle>;
  readonly delivery: Database<DeliveryHandle>;
  /** The storage hash of the definitions, which is also that of the database. */
  readonly storageHash: string;
  /** What migrating at startup did, or `undefined` when the server did not migrate. */
  readonly migrated: MigrateResult | undefined;
  /** Ends every connection of both pools. */
  readonly close: () => Promise<void>;
}

function refused(step: StartupStep, problems: readonly StartupProblem[]): CmsError {
  const list =
    problems.length === 1
      ? ` ${problems[0]?.message ?? ''}`
      : problems.map((problem) => `\n  - ${problem.message}`).join('');
  return new CmsError(
    ERROR_CODES.SERVER_STARTUP_REFUSED,
    `The server does not start (${IN_WORDS[step]}):${list}`,
    { details: { step, problems } },
  );
}

const ofIssue = (issue: ConfigIssue): StartupProblem => ({
  code: issue.code,
  message: `${issue.collection}${issue.path === '' ? '' : ` (${issue.path})`}: ${issue.message}`,
});

/** A connection string from the environment. The value is never repeated. */
function connectionStringOf(
  variables: StartupInput['variables'],
  variable: string,
  purpose: string,
): string {
  const value = variables[variable];
  if (value !== undefined && value !== '') return value;
  const message = `${variable} is not set. It holds the connection string of ${purpose}.`;
  throw new CmsError(
    ERROR_CODES.SERVER_INVALID_ENVIRONMENT,
    `The server does not start: ${message}`,
    { details: { problems: [{ variable, message }] } },
  );
}

/**
 * A connection of a pool, for the checks. A pool reports a database that
 * cannot be reached as the driver worded it; here it gets the code a
 * single connection has for the same thing.
 */
async function connected(
  pool: OpenedPool<DatabaseHandle>,
  variable: string,
  address: DatabaseAddress,
): Promise<PoolConnection> {
  try {
    return await pool.connect();
  } catch (error) {
    if (error instanceof CmsError) throw error;
    const cause = address.withoutSecrets(error);
    throw new CmsError(
      ERROR_CODES.DB_CONNECTION_FAILED,
      `Could not connect to ${address.redacted} (${variable}): ${cause.message}`,
      { details: { from: variable, target: address.redacted }, cause },
    );
  }
}

/** The parts of a configuration that passed `validateConfig`. */
function partsOf(config: unknown): Omit<ProjectConfig, 'collections'> & {
  readonly collections: readonly unknown[];
} {
  if (isPlainObject(config)) {
    const { locales, defaultLocale, collections } = config;
    if (
      Array.isArray(locales) &&
      locales.every((locale): locale is string => typeof locale === 'string') &&
      typeof defaultLocale === 'string' &&
      Array.isArray(collections)
    ) {
      return { locales, defaultLocale, collections };
    }
  }
  throw new TypeError(
    'A configuration that passed its check has locales, a default locale and collections.',
  );
}

/**
 * Runs every check the server makes before it listens, in the order of
 * ADR 0098, and returns the two databases the requests will use.
 *
 * | Step | A problem in `production` and `test` | In `development` |
 * | --- | --- | --- |
 * | `environment`: the environment is read, the configuration checked, the connection strings read | stops | stops |
 * | `definitions`: the value check, and that the migration engine can express them | stops | stops |
 * | `lockfile`: the hashes of the definitions against the lockfile | stops | warns |
 * | `connect`: both pools connect; the version of PostgreSQL | stops | stops |
 * | `tls`: the database sees TLS where a connection was opened with it (ADR 0104) | stops | warns |
 * | `migrate`: when it is on, the migration files are applied, on a connection of their own that is closed before the next step | stops | stops |
 * | `connections`: what each connection is and may do (ADR 0046) | stops | warns |
 * | `limits`: the timeouts are in force on both pools (ADR 0096) | stops | stops |
 * | `storageHash`: the definitions against the database (ADR 0052) | stops | stops |
 * | `catalog`: the catalog against the storage model, whole (ADR 0050) | stops | warns |
 * | `collations`: the ICU collation of every locale exists (ADR 0077) | stops | stops |
 * | `collationVersions`: recorded against actual | warns | warns |
 *
 * Within a step every problem is reported, not the first. A database on
 * another host without verified TLS is a warning at every start wherever
 * it is accepted at all: through the unsafe setting, or in development.
 *
 * It never generates a migration: when the definitions are ahead of the
 * migration files it stops and names `skelacms db generate` (ADR 0094).
 *
 * When it throws, both pools are closed.
 *
 * @throws CmsError `SERVER_INVALID_ENVIRONMENT`, `SERVER_STARTUP_REFUSED`
 *   with the step and every problem in its details, or the code of what
 *   failed underneath: `DB_INVALID_CONNECTION_STRING`, `DB_TLS_REQUIRED`,
 *   `DB_CONNECTION_FAILED`, `DB_POOL_TIMEOUT`,
 *   `DB_UNSUPPORTED_SERVER_VERSION`, `DB_INSTALLATION_UNREADABLE` and the
 *   codes of the migration runner
 */
export async function startUp(input: StartupInput): Promise<StartedServer> {
  const { variables, warn } = input;

  // --- environment: nothing here needs a database ---
  const environment = readEnvironment(variables);
  const strict = !environment.isDevelopment;
  /** A step that stops everywhere. */
  const must = (step: StartupStep, problems: readonly StartupProblem[]): void => {
    if (problems.length > 0) throw refused(step, problems);
  };
  /** A step that warns in development. */
  const should = (step: StartupStep, problems: readonly StartupProblem[]): void => {
    if (strict) must(step, problems);
    else for (const problem of problems) warn({ step, ...problem });
  };

  const settings = readDatabaseSettings(variables);
  must('environment', validateConfig(input.config).map(ofIssue));
  const parts = partsOf(input.config);

  /**
   * In development a connection string that asks for less than verified
   * TLS on another host is taken as written, with a warning (ADR 0104).
   * Only then: a string that asks for nothing is verified there as
   * everywhere. The same warning is given where the unsafe setting let
   * the string through.
   */
  const addressOf = (
    variable: string,
    purpose: string,
  ): { readonly address: DatabaseAddress; readonly settings: DatabaseSettings } => {
    const text = connectionStringOf(variables, variable, purpose);
    let used = settings;
    let address: DatabaseAddress;
    try {
      address = parseConnectionString(text, variable, settings);
    } catch (error) {
      const isWeak = error instanceof CmsError && error.code === ERROR_CODES.DB_TLS_REQUIRED;
      if (strict || !isWeak) throw error;
      used = { ...settings, withoutTls: true };
      address = parseConnectionString(text, variable, used);
    }
    for (const problem of weakTlsProblems(variable, address, settings)) {
      warn({ step: 'tls', ...problem });
    }
    return { address, settings: used };
  };
  const adminAddress = addressOf(
    ADMIN_URL_VARIABLE,
    'the server: the admin API and every write',
  ).address;
  const deliveryAddress = addressOf(DELIVERY_URL_VARIABLE, 'the delivery API').address;
  // Read only when the server migrates (ADR 0047).
  const owner = environment.migrateOnStart
    ? {
        text: connectionStringOf(
          variables,
          OWNER_URL_VARIABLE,
          'the user that deploys, which migrating at startup needs',
        ),
        settings: addressOf(OWNER_URL_VARIABLE, 'the user that deploys').settings,
      }
    : undefined;

  // --- definitions ---
  must(
    'definitions',
    validateCollections(parts.collections, { locales: parts.locales }).map(ofIssue),
  );
  // The value check passed, so the shape check returns every collection.
  const collections: CollectionDefinition[] = [];
  for (const collection of parts.collections) {
    const checked = checkShape(collection, () => undefined);
    if (checked !== undefined) collections.push(checked.collection);
  }
  const storage = buildStorageModel(collections);
  if (storage.model === undefined) throw refused('definitions', storage.issues.map(ofIssue));
  const model = storage.model;
  const storageHash = hashStorageModel(model);

  // --- lockfile ---
  should(
    'lockfile',
    checkSchemaLock({
      lockfileText: input.lockfileText,
      collections: parts.collections,
      locales: parts.locales,
    }).map(ofIssue),
  );

  // --- migrate, the part without a database: never from files that are behind ---
  const migrationFiles = owner === undefined ? undefined : await input.readMigrationFiles();
  if (migrationFiles !== undefined) {
    const read = readMigrations(migrationFiles);
    // A chain with issues is reported by the runner, with its own codes.
    const last = read.migrations.at(-1)?.to ?? EMPTY_STORAGE_HASH;
    if (read.issues.length === 0 && last !== storageHash) {
      throw refused('migrate', [
        {
          code: ERROR_CODES.DB_MIGRATION_MISSING,
          message: `The migration files bring a database to the storage hash ${last}, and the definitions of this server are at ${storageHash}. The server applies migrations and never writes one: run "skelacms db generate", review the migration and start again.`,
        },
      ]);
    }
  }

  // --- from here on, with the database ---
  const admin = openAdminPool(adminAddress, input.pools?.admin);
  const delivery = openDeliveryPool(deliveryAddress, input.pools?.delivery);
  const close = async (): Promise<void> => {
    await Promise.all([admin.database.close(), delivery.database.close()]);
  };
  let step: StartupStep = 'connect';
  try {
    const onAdmin = await connected(admin, ADMIN_URL_VARIABLE, adminAddress);
    try {
      const onDelivery = await connected(delivery, DELIVERY_URL_VARIABLE, deliveryAddress);
      try {
        await checkServerVersion(onAdmin);
        await checkServerVersion(onDelivery);

        step = 'tls';
        should(step, [
          ...brokenTlsProblems(ADMIN_URL_VARIABLE, adminAddress, await sessionIsEncrypted(onAdmin)),
          ...brokenTlsProblems(
            DELIVERY_URL_VARIABLE,
            deliveryAddress,
            await sessionIsEncrypted(onDelivery),
          ),
        ]);

        step = 'migrate';
        // On a connection of its own, which the runner closes before it
        // returns: no request is ever served while it exists (ADR 0047).
        const migrated =
          owner === undefined || migrationFiles === undefined
            ? undefined
            : await runMigrations({
                connectionString: owner.text,
                settings: owner.settings,
                files: migrationFiles,
              });

        step = 'connections';
        const own = await connectionProblems(onAdmin, onDelivery, adminAddress, deliveryAddress);
        should(step, own.problems);

        step = 'limits';
        must(step, [
          ...(await limitProblems(onAdmin, 'admin', admin.limits)),
          ...(await limitProblems(onDelivery, 'delivery', delivery.limits)),
        ]);

        step = 'storageHash';
        must(step, storageHashProblems(await recordedStorageHash(onAdmin), storageHash));

        step = 'catalog';
        should(
          step,
          compareCatalog(model, await readCatalog(onAdmin, own.roles)).map((difference) => ({
            code: ERROR_CODES.DB_CATALOG_DIFFERS,
            message: difference,
          })),
        );

        step = 'collations';
        const collations = await collationProblems(onAdmin, parts.locales);
        must(step, collations.missing);
        step = 'collationVersions';
        for (const problem of collations.versions) warn({ step, ...problem });

        return {
          environment,
          config: { locales: parts.locales, defaultLocale: parts.defaultLocale, collections },
          admin: admin.database,
          delivery: delivery.database,
          storageHash,
          migrated,
          close,
        };
      } finally {
        onDelivery.release();
      }
    } finally {
      onAdmin.release();
    }
  } catch (error) {
    await close();
    if (error instanceof CmsError) throw error;
    // The statement of a check failed. The error of the driver may quote
    // a connection string; what is kept is cleaned of it.
    const cause = adminAddress.withoutSecrets(deliveryAddress.withoutSecrets(error));
    throw new CmsError(
      ERROR_CODES.SERVER_STARTUP_REFUSED,
      `The server does not start (${IN_WORDS[step]}): the check could not be made: ${cause.message}`,
      { details: { step, problems: [] }, cause },
    );
  }
}
