/**
 * The catalogue of error codes.
 *
 * Codes are public API. A code is never renamed and never reused, and the
 * catalogue follows the same SemVer rules as the plugin API. A new failure
 * gets a new code. A code that is no longer produced stays here, marked as
 * retired in its comment.
 */
export const ERROR_CODES = {
  // --- Collection definitions (the config validator) ---

  /** An option that does not exist, often a misspelled one. */
  CONFIG_UNKNOWN_OPTION: 'CONFIG_UNKNOWN_OPTION',
  /** An option that must be present is missing. */
  CONFIG_MISSING_OPTION: 'CONFIG_MISSING_OPTION',
  /** An option has a value of the wrong kind, for example a string where a number belongs. */
  CONFIG_INVALID_OPTION_VALUE: 'CONFIG_INVALID_OPTION_VALUE',
  /** `schemaVersion` is not a version this code understands. */
  CONFIG_UNSUPPORTED_SCHEMA_VERSION: 'CONFIG_UNSUPPORTED_SCHEMA_VERSION',
  /** An `id` does not have the required prefix and shape. */
  CONFIG_INVALID_ID: 'CONFIG_INVALID_ID',
  /** The same `id` is used twice. */
  CONFIG_DUPLICATE_ID: 'CONFIG_DUPLICATE_ID',
  /** A collection or field name has characters or a shape that is not allowed. */
  CONFIG_INVALID_NAME: 'CONFIG_INVALID_NAME',
  /** A collection or field name gives a table or column name longer than PostgreSQL allows. */
  CONFIG_NAME_TOO_LONG: 'CONFIG_NAME_TOO_LONG',
  /** A name the system keeps for itself, such as `id`. */
  CONFIG_RESERVED_NAME: 'CONFIG_RESERVED_NAME',
  /** Two collections have the same name. */
  CONFIG_DUPLICATE_NAME: 'CONFIG_DUPLICATE_NAME',
  /** Two collections, or a collection and GraphQL itself, would give the same name in a GraphQL schema. */
  CONFIG_GRAPHQL_NAME_CLASH: 'CONFIG_GRAPHQL_NAME_CLASH',
  /** A label, a description or `defaultLocale` uses a locale that is not configured. */
  CONFIG_UNKNOWN_LOCALE: 'CONFIG_UNKNOWN_LOCALE',
  /** An option names a field that the collection does not have. */
  CONFIG_UNKNOWN_FIELD: 'CONFIG_UNKNOWN_FIELD',
  /** `search.fields` names a field that cannot be searched as text. */
  CONFIG_FIELD_NOT_SEARCHABLE: 'CONFIG_FIELD_NOT_SEARCHABLE',
  /** `titleField` names a field that a draft may leave empty. */
  CONFIG_TITLE_FIELD_NOT_REQUIRED: 'CONFIG_TITLE_FIELD_NOT_REQUIRED',
  /** A field has a `type` that does not exist. */
  CONFIG_UNKNOWN_FIELD_TYPE: 'CONFIG_UNKNOWN_FIELD_TYPE',
  /** A field has both `default` and `defaultFrom`. */
  CONFIG_DEFAULT_CONFLICT: 'CONFIG_DEFAULT_CONFLICT',
  /** `default` is not a valid value of the field. */
  CONFIG_INVALID_DEFAULT: 'CONFIG_INVALID_DEFAULT',
  /** A limit is not a valid value, or a value is beyond one: a negative or fractional length, a date that does not exist, an enum value that is too long. */
  CONFIG_INVALID_LIMIT: 'CONFIG_INVALID_LIMIT',
  /** A minimum is above its maximum. */
  CONFIG_MIN_ABOVE_MAX: 'CONFIG_MIN_ABOVE_MAX',
  /** `pattern` is not a valid regular expression. */
  CONFIG_INVALID_PATTERN: 'CONFIG_INVALID_PATTERN',
  /** A field has a `pattern` and no `maxLength`, or one above the limit for fields with a pattern. */
  CONFIG_PATTERN_WITHOUT_MAX_LENGTH: 'CONFIG_PATTERN_WITHOUT_MAX_LENGTH',
  /** `unique.scope` lists the same scope twice. */
  CONFIG_DUPLICATE_UNIQUE_SCOPE: 'CONFIG_DUPLICATE_UNIQUE_SCOPE',
  /** `unique` is scoped to the locale on a field that is not localized. */
  CONFIG_UNIQUE_SCOPE_NOT_LOCALIZED: 'CONFIG_UNIQUE_SCOPE_NOT_LOCALIZED',
  /** `live` is set on a field that cannot be live. */
  CONFIG_LIVE_FIELD_NOT_ALLOWED: 'CONFIG_LIVE_FIELD_NOT_ALLOWED',
  /** An option every field has is set on a field of a type that does not take it, such as `index` on a boolean. */
  CONFIG_OPTION_NOT_FOR_FIELD_TYPE: 'CONFIG_OPTION_NOT_FOR_FIELD_TYPE',
  /** A `unique` or an index of a collection names fewer than two fields, more than eight, or one field twice (ADR 0157). */
  CONFIG_INVALID_FIELD_LIST: 'CONFIG_INVALID_FIELD_LIST',
  /** A `unique` or an index of a collection names a localized field, which the first slice does not build (ADR 0157). */
  CONFIG_LOCALIZED_FIELD_NOT_ALLOWED: 'CONFIG_LOCALIZED_FIELD_NOT_ALLOWED',
  /** A `unique` of a collection names a private field (ADR 0157): refused in every collection, with drafts or without. */
  CONFIG_PRIVATE_UNIQUE_FIELD: 'CONFIG_PRIVATE_UNIQUE_FIELD',
  /** Two entries of `unique` are over the same fields, two of `indexes` over the same fields in the same order, or two entries would get the same name in the database. */
  CONFIG_DUPLICATE_CONSTRAINT: 'CONFIG_DUPLICATE_CONSTRAINT',
  /** A slug is generated from a field that is not text. */
  CONFIG_SLUG_SOURCE_NOT_TEXT: 'CONFIG_SLUG_SOURCE_NOT_TEXT',
  /** A localized slug is generated from a field that is not localized. */
  CONFIG_SLUG_SOURCE_NOT_LOCALIZED: 'CONFIG_SLUG_SOURCE_NOT_LOCALIZED',
  /** A slug that is not private is generated from a private field, and would publish what that field holds. */
  CONFIG_PRIVATE_SLUG_SOURCE: 'CONFIG_PRIVATE_SLUG_SOURCE',
  /** `defaultSort` names a private field: the order of a published list would reveal its values. */
  CONFIG_PRIVATE_DEFAULT_SORT: 'CONFIG_PRIVATE_DEFAULT_SORT',
  /** `defaultSort` names a text a list cannot be sorted by: a `text` field without a `maxLength` of at most 200, or an enum with a longer value. */
  CONFIG_DEFAULT_SORT_NOT_SORTABLE: 'CONFIG_DEFAULT_SORT_NOT_SORTABLE',
  /** A collection with drafts says `delivery` (ADR 0186): refused whatever its value, since such a collection is delivered by publishing. */
  CONFIG_DELIVERY_WITH_DRAFTS: 'CONFIG_DELIVERY_WITH_DRAFTS',
  /** `titleField` names a private field, and the title of a document is shown wherever the document is. */
  CONFIG_PRIVATE_TITLE_FIELD: 'CONFIG_PRIVATE_TITLE_FIELD',
  /** `titleField` names a field of a type whose value is no line of text to read a document by: a json field. */
  CONFIG_TITLE_FIELD_TYPE: 'CONFIG_TITLE_FIELD_TYPE',
  /** An enum has no options. */
  CONFIG_ENUM_WITHOUT_OPTIONS: 'CONFIG_ENUM_WITHOUT_OPTIONS',
  /** Two options of an enum have the same value. */
  CONFIG_DUPLICATE_ENUM_VALUE: 'CONFIG_DUPLICATE_ENUM_VALUE',
  /** A money field has no currency. */
  CONFIG_MONEY_WITHOUT_CURRENCIES: 'CONFIG_MONEY_WITHOUT_CURRENCIES',
  /** A currency of a money field is no code of the table of currencies (plan repository, ADR 0169). */
  CONFIG_UNKNOWN_CURRENCY: 'CONFIG_UNKNOWN_CURRENCY',
  /** A money field names a currency twice. */
  CONFIG_DUPLICATE_CURRENCY: 'CONFIG_DUPLICATE_CURRENCY',
  /** A money field has `min` or `max` and currencies that differ in decimals: a limit in the smallest unit would be another sum in each. */
  CONFIG_MONEY_LIMIT_MIXED_DECIMALS: 'CONFIG_MONEY_LIMIT_MIXED_DECIMALS',

  // --- The project configuration (the value check) ---

  /** A locale of the project does not have the shape of a locale, such as `hr` or `pt-BR`. */
  CONFIG_INVALID_LOCALE: 'CONFIG_INVALID_LOCALE',
  /** `timeZone` of the project is not "UTC" or the name of a place such as "Europe/Zagreb" (ADR 0161). */
  CONFIG_INVALID_TIME_ZONE: 'CONFIG_INVALID_TIME_ZONE',
  /** `locales` names the same locale twice. */
  CONFIG_DUPLICATE_LOCALE: 'CONFIG_DUPLICATE_LOCALE',
  /** The configuration has a key or a value that looks like a secret. Secrets come from the environment only. */
  CONFIG_SECRET_IN_CONFIGURATION: 'CONFIG_SECRET_IN_CONFIGURATION',

  // --- Collection definition files (the source check) ---

  /** The definition file is not valid TypeScript. */
  CONFIG_SOURCE_SYNTAX_ERROR: 'CONFIG_SOURCE_SYNTAX_ERROR',
  /** The file does not consist of one exported `defineCollection({...})` call. */
  CONFIG_SOURCE_NOT_A_DEFINITION: 'CONFIG_SOURCE_NOT_A_DEFINITION',
  /** The file contains a statement other than the import and the definition. */
  CONFIG_SOURCE_UNEXPECTED_STATEMENT: 'CONFIG_SOURCE_UNEXPECTED_STATEMENT',
  /** A value in the definition is computed, not written out as a literal. */
  CONFIG_SOURCE_NOT_A_LITERAL: 'CONFIG_SOURCE_NOT_A_LITERAL',
  /** The same key is written twice in one object. */
  CONFIG_SOURCE_DUPLICATE_KEY: 'CONFIG_SOURCE_DUPLICATE_KEY',
  /** A `__proto__` key, which would change the object and create no option. */
  CONFIG_SOURCE_PROTO_KEY: 'CONFIG_SOURCE_PROTO_KEY',

  // --- The project configuration file (the source check) ---

  /** The file does not consist of its imports and one `export default defineConfig({...})`. */
  CONFIG_SOURCE_NOT_A_CONFIGURATION: 'CONFIG_SOURCE_NOT_A_CONFIGURATION',
  /** An element of `collections` is not a name that a relative import of the configuration binds. */
  CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION: 'CONFIG_SOURCE_NOT_AN_IMPORTED_DEFINITION',
  /** A relative import of the configuration does not lead to a definition file of the project: the file is missing, lies outside the project, or exports another name. */
  CONFIG_SOURCE_IMPORT_NOT_RESOLVED: 'CONFIG_SOURCE_IMPORT_NOT_RESOLVED',

  // --- The schema lockfile ---

  /** The schema lockfile is not valid JSON or does not have the shape the tooling writes. */
  CONFIG_LOCKFILE_INVALID: 'CONFIG_LOCKFILE_INVALID',
  /** The schema lockfile has a `lockfileVersion` this code does not understand. */
  CONFIG_LOCKFILE_UNSUPPORTED_VERSION: 'CONFIG_LOCKFILE_UNSUPPORTED_VERSION',
  /** The schema lockfile is missing, or is not what the definitions produce now. */
  CONFIG_LOCKFILE_OUT_OF_DATE: 'CONFIG_LOCKFILE_OUT_OF_DATE',
  /** The schema lockfile is up to date except that it has Windows line endings. */
  CONFIG_LOCKFILE_LINE_ENDINGS: 'CONFIG_LOCKFILE_LINE_ENDINGS',
  /** A definition uses an id that the lockfile records for something else, retired or not. */
  CONFIG_ID_REUSED: 'CONFIG_ID_REUSED',
  /** A field or collection in the lockfile is gone from the definitions, and retiring it was not confirmed. */
  CONFIG_RETIREMENT_NOT_CONFIRMED: 'CONFIG_RETIREMENT_NOT_CONFIRMED',
  /** An id was given for retiring that cannot be retired: it is still defined, unknown or already retired. */
  CONFIG_INVALID_RETIREMENT: 'CONFIG_INVALID_RETIREMENT',

  // --- The database: connections and the bootstrap ---

  /** A connection string is not a `postgres://` URL with a user and a database. */
  DB_INVALID_CONNECTION_STRING: 'DB_INVALID_CONNECTION_STRING',
  /** The database could not be reached, or refused the user. */
  DB_CONNECTION_FAILED: 'DB_CONNECTION_FAILED',
  /** The PostgreSQL server is older than the minimum supported version. */
  DB_UNSUPPORTED_SERVER_VERSION: 'DB_UNSUPPORTED_SERVER_VERSION',
  /** A prefix for role names has characters that are not allowed, or is too long. */
  DB_INVALID_ROLE_PREFIX: 'DB_INVALID_ROLE_PREFIX',
  /** The connected user may not do what the bootstrap needs: it does not own the database, or may not create roles. */
  DB_BOOTSTRAP_NOT_PERMITTED: 'DB_BOOTSTRAP_NOT_PERMITTED',
  /** The database or the cluster already holds something the bootstrap would create, and it is not this installation's. */
  DB_BOOTSTRAP_CONFLICT: 'DB_BOOTSTRAP_CONFLICT',
  /** The bootstrap failed for a reason it did not foresee. Nothing was changed. */
  DB_BOOTSTRAP_FAILED: 'DB_BOOTSTRAP_FAILED',
  /** `cms.installation` cannot be read: the database is not set up, or the connection is not the server's. */
  DB_INSTALLATION_UNREADABLE: 'DB_INSTALLATION_UNREADABLE',
  /** A connection of the server may do more than its role allows, or is not a member of its role. */
  DB_UNSAFE_CONNECTION: 'DB_UNSAFE_CONNECTION',

  // --- The database: migrations ---

  /** A definition, or a change of one, that the migration engine cannot express yet. */
  DB_MIGRATION_NOT_SUPPORTED: 'DB_MIGRATION_NOT_SUPPORTED',
  /** A table, column, constraint or index would get a name longer than PostgreSQL allows. */
  DB_MIGRATION_NAME_TOO_LONG: 'DB_MIGRATION_NAME_TOO_LONG',
  /** A column or a table would be dropped, and the id that would allow it is not retired. */
  DB_MIGRATION_NOT_RETIRED: 'DB_MIGRATION_NOT_RETIRED',
  /** A file in the migrations directory is not what the tooling writes: its name, its header, a placeholder, or a file without its pair. */
  DB_MIGRATION_INVALID_FILE: 'DB_MIGRATION_INVALID_FILE',
  /** A migration contains a statement that controls the transaction, the role or the session. */
  DB_MIGRATION_REFUSED_STATEMENT: 'DB_MIGRATION_REFUSED_STATEMENT',
  /** The snapshot beside a migration is not valid JSON or not a storage model. */
  DB_MIGRATION_INVALID_SNAPSHOT: 'DB_MIGRATION_INVALID_SNAPSHOT',
  /** The migrations do not form one chain: a number is missing or used twice, or a hash does not continue the one before. */
  DB_MIGRATION_BROKEN_CHAIN: 'DB_MIGRATION_BROKEN_CHAIN',
  /** The definitions changed and no migration was generated: the last snapshot is not their storage model. */
  DB_MIGRATION_MISSING: 'DB_MIGRATION_MISSING',
  /** The SQL file of a migration has Windows line endings or a byte order mark. Its content may be right, but its bytes are what is checked. */
  DB_MIGRATION_LINE_ENDINGS: 'DB_MIGRATION_LINE_ENDINGS',
  /** `cms.installation` records a role name that the bootstrap could not have written. */
  DB_INSTALLATION_ROLES_INVALID: 'DB_INSTALLATION_ROLES_INVALID',
  /** The database has not been set up by the bootstrap: a schema or a table of `cms` is missing. */
  DB_NOT_SET_UP: 'DB_NOT_SET_UP',
  /** The connected user may not act as the owner role, so it cannot migrate. */
  DB_MIGRATION_NOT_PERMITTED: 'DB_MIGRATION_NOT_PERMITTED',
  /** What `cms.migrations` records is not what the migration files say: a file of an applied migration is missing or was changed, or the record has a gap. */
  DB_MIGRATION_HISTORY_MISMATCH: 'DB_MIGRATION_HISTORY_MISMATCH',
  /** Before a migration: the database is not in the state its snapshot says. It was changed by hand. */
  DB_MIGRATION_DATABASE_DIFFERS: 'DB_MIGRATION_DATABASE_DIFFERS',
  /** After the SQL of a migration: the database is not what the migration's own snapshot says. Rolled back. */
  DB_MIGRATION_RESULT_DIFFERS: 'DB_MIGRATION_RESULT_DIFFERS',
  /** Rows the database holds break a CHECK or a unique index a migration adds or changes (ADR 0158). Names the rule and the table from the model of the migration, never a row. Rolled back; nothing was changed. */
  DB_MIGRATION_ROWS_BREAK_RULE: 'DB_MIGRATION_ROWS_BREAK_RULE',
  /** The SQL of a migration failed, or left the transaction, the role or the search path it was given. Rolled back where that is still possible. */
  DB_MIGRATION_FAILED: 'DB_MIGRATION_FAILED',
  /** A lock was not given within the lock timeout: another run migrates, or a query of the server holds a table. Rolled back; the command can be run again. */
  DB_MIGRATION_LOCK_TIMEOUT: 'DB_MIGRATION_LOCK_TIMEOUT',
  /** The SQL of a migration changed something in the schema `cms`, which only the bootstrap and the runner write. Rolled back. */
  DB_MIGRATION_CHANGED_CMS: 'DB_MIGRATION_CHANGED_CMS',

  // --- The database: queries of the data layer ---

  /** A query of the data layer failed in the database or on the way to it. The details hold the SQLSTATE and the names of the constraint, the table and the column; never the driver's message or detail, which quote data. */
  DB_QUERY_FAILED: 'DB_QUERY_FAILED',
  /** The database ended a transaction of the data layer for a reason that sending it again may not meet: a deadlock (SQLSTATE 40P01), a serialization failure (40001), a lock that was not granted in time (55P03), or a transaction that stood idle too long (25P03). Nothing was written, and the same operation may be sent again. The details hold the SQLSTATE. */
  DB_TRANSACTION_ABORTED: 'DB_TRANSACTION_ABORTED',
  /** The database cancelled a statement of the data layer that ran longer than the server allows (SQLSTATE 57014). Nothing was written. Sending the same request again will most likely take as long. */
  DB_QUERY_CANCELLED: 'DB_QUERY_CANCELLED',
  /** A connection string names a database on another host and asks for less than verified TLS. Such a database is reached with `sslmode=verify-full`, or with no `sslmode`, which means the same there. Only the setting `SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true` accepts less. */
  DB_TLS_REQUIRED: 'DB_TLS_REQUIRED',
  /** No connection of a pool could be had in time: every one is in use, or the database does not answer. The request did nothing. */
  DB_POOL_TIMEOUT: 'DB_POOL_TIMEOUT',
  /** A connection that was opened with TLS is not encrypted where it reaches the database: something in between, a connection pooler for one, passes it on in the clear. Found at startup, by asking the database. */
  DB_CONNECTION_NOT_ENCRYPTED: 'DB_CONNECTION_NOT_ENCRYPTED',
  /** A timeout that every connection of a pool is opened with is not in force on a connection of it: something between the server and the database drops the parameters of a connection. Found at startup. */
  DB_LIMITS_NOT_IN_FORCE: 'DB_LIMITS_NOT_IN_FORCE',
  /** The time zone or the date style of a session is not the one every connection of ours is opened with (ADR 0160): something between the server and the database drops the options of a connection. Found at startup, and by the migration runner on its own connection. */
  DB_SESSION_SETTINGS_NOT_IN_FORCE: 'DB_SESSION_SETTINGS_NOT_IN_FORCE',
  /** The database does not know the time zone of the project by that exact name (ADR 0161). Found at startup. */
  DB_TIME_ZONE_UNKNOWN: 'DB_TIME_ZONE_UNKNOWN',
  /** The database is not at the storage hash of the definitions the server loaded: migrations are pending, or the server is older than the database. Found at startup. */
  DB_STORAGE_HASH_MISMATCH: 'DB_STORAGE_HASH_MISMATCH',
  /** The tables, columns, constraints, indexes, grants or owners in `content` and `published` are not what the definitions describe, although the storage hash agrees: the database was changed outside of migrations. Found at startup. */
  DB_CATALOG_DIFFERS: 'DB_CATALOG_DIFFERS',
  /** The database has no ICU collation for a locale of the project, so text of that locale can be neither matched nor sorted. Found at startup. */
  DB_COLLATION_MISSING: 'DB_COLLATION_MISSING',
  /** The version a collation was recorded with is not the one the database uses now: after an upgrade of ICU the order of text may have changed, and indexes built with the old order are wrong until they are rebuilt. A warning at startup, never a refusal. */
  DB_COLLATION_VERSION_MISMATCH: 'DB_COLLATION_VERSION_MISMATCH',

  // --- The server: its startup ---

  /** A variable of the environment that the server reads has a value it does not accept. The server does not guess: it stops. */
  SERVER_INVALID_ENVIRONMENT: 'SERVER_INVALID_ENVIRONMENT',
  /** A check that the server makes before it listens found something that stops it (ADR 0098). The details name the step and list every problem of it, each with its own code. */
  SERVER_STARTUP_REFUSED: 'SERVER_STARTUP_REFUSED',
  /** The admin API, which has no login until authentication exists, is reachable from the network: the server runs as development on a host that is no loopback address, and the unsafe setting accepts it (ADR 0095). A warning at every start. */
  SERVER_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'SERVER_ADMIN_WITHOUT_LOGIN_ON_NETWORK',
  /** An unsafe setting is set where it changes nothing: `SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK` outside development, where there is no admin API to open. A warning at every start, so that the setting is not taken for one that is in force, or left behind. */
  SERVER_SETTING_WITHOUT_EFFECT: 'SERVER_SETTING_WITHOUT_EFFECT',
  /** A request carried `X-Forwarded-For` on a connection that is not from a proxy named in `SKELACMS_TRUSTED_PROXIES`: a reverse proxy probably stands in front of the server and is not named, so the rate limit counts every visitor as that proxy and all of them share one limit (ADR 0102). A warning, once a process, without the value of the header. */
  SERVER_PROXY_NOT_NAMED: 'SERVER_PROXY_NOT_NAMED',
  /** The server is to serve the admin and its built files are not there: the admin was not built (ADR 0129). The server stops; `pnpm build` makes them. */
  SERVER_ADMIN_NOT_BUILT: 'SERVER_ADMIN_NOT_BUILT',
  /** The built files of the admin are there and are not what a build of ours writes: a manifest that cannot be read, a file outside `assets/` or without a hash in its name, a file of a kind the server has no content type for, or a page with an inline script or style (ADR 0129, 0130). The server stops and serves none of it. */
  SERVER_ADMIN_BUILD_INVALID: 'SERVER_ADMIN_BUILD_INVALID',

  // --- Outcomes of an API call ---
  //
  // A code without a prefix is something a client of an API is expected to
  // handle (plan repository, ADR 0063). Every other code has the prefix of
  // its area.

  /** Something failed that the client can do nothing about. A response carries this code and the id of the request, and nothing else: the cause is in the log of the server (ADR 0048, 0099). The core never throws it; an API answers with it for every error that is not an outcome on this list. */
  INTERNAL: 'INTERNAL',
  /** A write was refused: its input is not what the definition accepts. The details list every problem, without the values. */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  /** A unique field has a value that another document holds. The details name the field and the locale, never the value. */
  UNIQUE_VIOLATION: 'UNIQUE_VIOLATION',
  /** A save was based on a version that is no longer the current one. The details hold the current version. */
  VERSION_CONFLICT: 'VERSION_CONFLICT',
  /** A client sent more requests than the limit of an API allows in its window (ADR 0102). The response says when to come back, and nothing else about the limit (ADR 0114). The core never throws it; the server answers with it. */
  RATE_LIMITED: 'RATE_LIMITED',
  /** There is no such document. The details name the collection, and nothing tells a document that does not exist from one that may not be seen. */
  NOT_FOUND: 'NOT_FOUND',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
