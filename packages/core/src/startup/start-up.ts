import { OWNER_URL_VARIABLE } from '../data/bootstrap-database.ts';
import {
  ADMIN_URL_VARIABLE,
  connectionProblems,
  DELIVERY_URL_VARIABLE,
} from '../data/check-server-connections.ts';
import { readDatabaseSettings } from '../data/database-settings.ts';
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
import type { ConfigProblem } from '../schema/validation/config-problem.ts';
import { validateCollections } from '../schema/validation/validate-collections.ts';
import { validateConfig } from '../schema/validation/validate-config.ts';
import {
  ADMIN_ON_NETWORK_VARIABLE,
  ALLOWED_HOSTS_VARIABLE,
  readEnvironment,
  type ServerEnvironment,
} from './read-environment.ts';
import {
  brokenTlsProblems,
  collationProblems,
  EMPTY_STORAGE_HASH,
  limitProblems,
  recordedStorageHash,
  sessionIsEncrypted,
  sessionProblemsOfPools,
  type StartupProblem,
  storageHashProblems,
  timeZoneProblems,
  weakTlsProblems,
} from './startup-checks.ts';

// What the server does before it listens (plan repository, ADR 0098), in
// the order of that ADR. Everything that needs no database comes first, so
// a broken definition is reported without a connection. Nothing is
// repaired: no step changes the database or a file, except migrating.

/**
 * The steps, in the order they run. The step about TLS is the one ADR
 * 0104 adds, "after the pools connect". The step about the sessions (ADR
 * 0160) comes before anything reads or writes a time, migrating included:
 * where something drops the options of a connection, the operator is told
 * that, and not that the catalog differs.
 */
export const STARTUP_STEPS = [
  'environment',
  'definitions',
  'lockfile',
  'connect',
  'tls',
  'session',
  'migrate',
  'connections',
  'limits',
  'storageHash',
  'catalog',
  'collations',
  'collationVersions',
  'timeZone',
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
  session: 'the time zone and the date style of the sessions',
  storageHash: 'the storage hash',
  catalog: 'the database against the definitions',
  collations: 'the collations of the locales',
  collationVersions: 'the versions of the collations',
  timeZone: 'the time zone of the project',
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
/** What a step came to. `skipped` is the step `migrate` of a server that does not migrate. */
export interface StartupStepResult {
  readonly step: StartupStep;
  readonly result: 'passed' | 'warned' | 'skipped';
}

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
  /** Every step in order, with what it came to: for the log of the startup (ADR 0103). */
  readonly steps: readonly StartupStepResult[];
  /** The two databases as they may be shown: host, port and name, never a password. */
  readonly databases: { readonly admin: string; readonly delivery: string };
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

const ofProblem = (problem: ConfigProblem): StartupProblem => ({
  code: problem.code,
  message: `${problem.collection}${problem.path === '' ? '' : ` (${problem.path})`}: ${problem.message}`,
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
function partsOf(config: unknown): Omit<ProjectConfig, 'collections' | 'delivery'> & {
  readonly collections: readonly unknown[];
  readonly delivery: { readonly corsOrigins: readonly string[] };
} {
  if (isPlainObject(config)) {
    const { locales, defaultLocale, timeZone, collections } = config;
    if (
      Array.isArray(locales) &&
      locales.every((locale): locale is string => typeof locale === 'string') &&
      typeof defaultLocale === 'string' &&
      typeof timeZone === 'string' &&
      Array.isArray(collections)
    ) {
      // Checked by validateConfig: a list of origins, or nothing.
      const delivery: unknown = config['delivery'];
      const origins: unknown = isPlainObject(delivery) ? delivery['corsOrigins'] : undefined;
      const corsOrigins = Array.isArray(origins)
        ? origins.filter((origin): origin is string => typeof origin === 'string')
        : [];
      return { locales, defaultLocale, timeZone, collections, delivery: { corsOrigins } };
    }
  }
  throw new TypeError(
    'A configuration that passed its check has locales, a default locale, a time zone and collections.',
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
 * | `tls`: the database sees TLS where a connection was opened with it (ADR 0104, 0109) | stops | stops |
 * | `session`: every session runs in UTC and writes dates as ISO, on both pools (ADR 0160) | stops | stops |
 * | `migrate`: when it is on, the migration files are applied, on a connection of their own that is closed before the next step | stops | stops |
 * | `connections`: what each connection is and may do (ADR 0046) | stops | warns |
 * | `limits`: the timeouts are in force on both pools (ADR 0096) | stops | stops |
 * | `storageHash`: the definitions against the database (ADR 0052) | stops | stops |
 * | `catalog`: the catalog against the storage model, whole (ADR 0050, 0108) | stops | warns, when the server does not migrate |
 * | `collations`: the ICU collation of every locale exists (ADR 0077) | stops | stops |
 * | `collationVersions`: recorded against actual | warns | warns |
 * | `timeZone`: the database knows the time zone of the project by its exact name (ADR 0161) | stops | stops |
 *
 * Within a step every problem is reported, not the first.
 *
 * TLS does not depend on the environment (ADR 0109): a database on another
 * host without verified TLS is refused everywhere, and where the unsafe
 * setting accepts it, that is a warning at every start.
 *
 * When the server migrates, which is the default in development, a
 * database that was changed by hand stops it there as well: the migration
 * runner makes the comparison of `catalog` first and refuses (ADR 0108).
 * The warning is reached only with `SKELACMS_MIGRATE_ON_START=false`.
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
  const { variables } = input;
  const warned = new Set<StartupStep>();
  const warn = (warning: StartupWarning): void => {
    warned.add(warning.step);
    input.warn(warning);
  };

  /**
   * The steps whose check was made, in the order they were made. What the
   * server reports is this list and not the list above, so a check that is
   * left out or moved shows in what a start returns. `must` and `should`
   * write it down themselves, with the findings in hand; a step that has
   * neither says `reached`.
   */
  const made: StartupStep[] = [];
  const reached = (name: StartupStep): void => {
    if (made.at(-1) !== name) made.push(name);
  };

  // --- environment: nothing here needs a database ---
  const environment = readEnvironment(variables);
  const strict = !environment.isDevelopment;
  /** A step that stops everywhere. */
  const must = (name: StartupStep, problems: readonly StartupProblem[]): void => {
    reached(name);
    if (problems.length > 0) throw refused(name, problems);
  };
  /** A step that warns in development. */
  const should = (name: StartupStep, problems: readonly StartupProblem[]): void => {
    reached(name);
    if (strict) must(name, problems);
    else for (const problem of problems) warn({ step: name, ...problem });
  };

  if (environment.adminWithoutLoginOnNetwork) {
    warn({
      step: 'environment',
      code: ERROR_CODES.SERVER_ADMIN_WITHOUT_LOGIN_ON_NETWORK,
      message: `The admin API has no login and the server listens on ${environment.host}, which is accepted only because ${ADMIN_ON_NETWORK_VARIABLE} is set. Whoever reaches that host can read and change every document. A browser reaches the admin API only by the hosts that ${ALLOWED_HOSTS_VARIABLE} names.`,
    });
  }
  // Outside development the setting opens nothing: there is no admin API.
  // Said aloud, so that nobody takes it for a setting that is in force.
  if (!environment.isDevelopment && variables[ADMIN_ON_NETWORK_VARIABLE] === 'true') {
    warn({
      step: 'environment',
      code: ERROR_CODES.SERVER_SETTING_WITHOUT_EFFECT,
      message: `${ADMIN_ON_NETWORK_VARIABLE} is set and has no effect in ${environment.name}: the admin API without a login exists in development only. Remove the setting.`,
    });
  }
  const settings = readDatabaseSettings(variables);
  must('environment', validateConfig(input.config).map(ofProblem));
  const parts = partsOf(input.config);

  /**
   * A connection string is read once, and the environment decides nothing
   * about TLS (ADR 0109): a string that asks for less than verified TLS on
   * another host is refused here, in development as anywhere. Where the
   * unsafe setting let one through, that is said at every start.
   */
  const addressOf = (variable: string, purpose: string): DatabaseAddress => {
    const address = parseConnectionString(
      connectionStringOf(variables, variable, purpose),
      variable,
      settings,
    );
    for (const problem of weakTlsProblems(variable, address)) warn({ step: 'tls', ...problem });
    return address;
  };
  const adminAddress = addressOf(ADMIN_URL_VARIABLE, 'the server: the admin API and every write');
  const deliveryAddress = addressOf(DELIVERY_URL_VARIABLE, 'the delivery API');
  // Read only when the server migrates (ADR 0047).
  const ownerText = environment.migrateOnStart
    ? connectionStringOf(
        variables,
        OWNER_URL_VARIABLE,
        'the user that deploys, which migrating at startup needs',
      )
    : undefined;
  if (ownerText !== undefined) addressOf(OWNER_URL_VARIABLE, 'the user that deploys');

  // --- definitions ---
  must(
    'definitions',
    validateCollections(parts.collections, { locales: parts.locales }).map(ofProblem),
  );
  // The value check passed, so the shape check returns every collection.
  const collections: CollectionDefinition[] = [];
  for (const collection of parts.collections) {
    const checked = checkShape(collection, () => undefined);
    if (checked !== undefined) collections.push(checked.collection);
  }
  const storage = buildStorageModel(collections);
  if (storage.model === undefined) throw refused('definitions', storage.problems.map(ofProblem));
  const model = storage.model;
  const storageHash = hashStorageModel(model);

  // --- lockfile ---
  should(
    'lockfile',
    checkSchemaLock({
      lockfileText: input.lockfileText,
      collections: parts.collections,
      locales: parts.locales,
    }).map(ofProblem),
  );

  // --- migrate, the part without a database: never from files that are behind ---
  const migrationFiles = ownerText === undefined ? undefined : await input.readMigrationFiles();
  if (migrationFiles !== undefined) {
    const read = readMigrations(migrationFiles);
    // A chain with problems is reported by the runner, with its own codes.
    const last = read.migrations.at(-1)?.to ?? EMPTY_STORAGE_HASH;
    if (read.problems.length === 0 && last !== storageHash) {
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
  /** The step that is being made, for the words of a check that could not be made. */
  let step: StartupStep = 'connect';
  try {
    const onAdmin = await connected(admin, ADMIN_URL_VARIABLE, adminAddress);
    try {
      const onDelivery = await connected(delivery, DELIVERY_URL_VARIABLE, deliveryAddress);
      try {
        await checkServerVersion(onAdmin);
        await checkServerVersion(onDelivery);
        reached('connect');

        step = 'tls';
        must('tls', [
          ...brokenTlsProblems(ADMIN_URL_VARIABLE, adminAddress, await sessionIsEncrypted(onAdmin)),
          ...brokenTlsProblems(
            DELIVERY_URL_VARIABLE,
            deliveryAddress,
            await sessionIsEncrypted(onDelivery),
          ),
        ]);

        // Before anything reads or writes a time (ADR 0160).
        step = 'session';
        must('session', await sessionProblemsOfPools({ admin: onAdmin, delivery: onDelivery }));

        step = 'migrate';
        // On a connection of its own, which the runner closes before it
        // returns: no request is ever served while it exists (ADR 0047).
        const migrated =
          ownerText === undefined || migrationFiles === undefined
            ? undefined
            : await runMigrations({
                connectionString: ownerText,
                settings,
                files: migrationFiles,
              });
        reached('migrate');

        step = 'connections';
        const own = await connectionProblems(onAdmin, onDelivery, adminAddress, deliveryAddress);
        should('connections', own.problems);

        step = 'limits';
        must('limits', [
          ...(await limitProblems(onAdmin, 'admin', admin.limits)),
          ...(await limitProblems(onDelivery, 'delivery', delivery.limits)),
        ]);

        step = 'storageHash';
        must('storageHash', storageHashProblems(await recordedStorageHash(onAdmin), storageHash));

        step = 'catalog';
        should(
          'catalog',
          compareCatalog(model, await readCatalog(onAdmin, own.roles)).map((difference) => ({
            code: ERROR_CODES.DB_CATALOG_DIFFERS,
            message: difference,
          })),
        );

        step = 'collations';
        const collations = await collationProblems(onAdmin, parts.locales);
        must('collations', collations.missing);
        step = 'collationVersions';
        reached('collationVersions');
        for (const problem of collations.versions) warn({ step: 'collationVersions', ...problem });

        step = 'timeZone';
        must('timeZone', await timeZoneProblems(onAdmin, parts.timeZone));

        return {
          environment,
          config: {
            locales: parts.locales,
            defaultLocale: parts.defaultLocale,
            timeZone: parts.timeZone,
            collections,
            delivery: parts.delivery,
          },
          admin: admin.database,
          delivery: delivery.database,
          storageHash,
          migrated,
          steps: made.map((name) => ({
            step: name,
            result:
              name === 'migrate' && migrated === undefined
                ? 'skipped'
                : warned.has(name)
                  ? 'warned'
                  : 'passed',
          })),
          databases: { admin: adminAddress.redacted, delivery: deliveryAddress.redacted },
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
