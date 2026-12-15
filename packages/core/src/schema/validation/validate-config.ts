import { isPlainObject, shownKey } from '../../data/shown-key.ts';
import { ERROR_CODES, type ErrorCode } from '../../errors/error-codes.ts';
import { LOCALE_SHAPE, LOCALE_SHAPE_IN_WORDS } from '../locale.ts';
import { CONFIG_FILE_NAME } from '../project-config.ts';
import { isTimeZoneName, TIME_ZONE_IN_WORDS } from '../time-zone.ts';
import type { ConfigProblem } from './config-problem.ts';
import { quoteList } from './quote-list.ts';

/** The name the problems of the configuration are reported under, where a collection's name stands otherwise. */
export const CONFIG_PROBLEM_OWNER = `(${CONFIG_FILE_NAME})`;

const KNOWN_KEYS: readonly string[] = [
  'locales',
  'defaultLocale',
  'timeZone',
  'collections',
  'delivery',
];
const DELIVERY_KEYS: readonly string[] = ['corsOrigins'];

/** More origins than any project lists. The list is compared on every request of a browser. */
const MAX_ORIGINS = 100;
const HOST_NAME =
  '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*';
/**
 * An origin as a browser sends it (ADR 0101): a scheme, a host in lower
 * case and a port when it is not the default one. Nothing after it: no
 * path, no slash, and no user.
 */
const ORIGIN = new RegExp(`^(https?)://(${HOST_NAME}|\\[[0-9a-f:]+\\])(?::([1-9]\\d{0,4}))?$`);
const LOOPBACK_ORIGIN_HOSTS: readonly string[] = ['localhost', '127.0.0.1', '[::1]'];
const DEFAULT_PORTS: Readonly<Record<string, string>> = { https: '443', http: '80' };

/** What is wrong with an entry of `delivery.corsOrigins`, or `undefined`. The entry is never repeated. */
function originProblem(origin: unknown): string | undefined {
  if (typeof origin !== 'string')
    return 'An origin is a string, for example "https://shop.example".';
  if (origin.includes('*')) {
    return 'An origin is written out whole. There is no "*" and no pattern: a page of any origin, or of any subdomain, could then read through the browser of a visitor.';
  }
  const match = ORIGIN.exec(origin);
  if (match === null) {
    return 'An origin is a scheme, a host in lower case and an optional port, and nothing after it: "https://shop.example" or "https://shop.example:8443", without a path and without a slash at the end.';
  }
  const [, scheme, host, port] = match;
  if (scheme === 'http' && (host === undefined || !LOOPBACK_ORIGIN_HOSTS.includes(host))) {
    return 'An origin is "https". "http" is accepted only on localhost, 127.0.0.1 and [::1], for development.';
  }
  if (port !== undefined && (Number(port) > 65_535 || port === DEFAULT_PORTS[scheme ?? ''])) {
    return 'The port of an origin is from 1 to 65535, and the default port of the scheme is left out, as a browser leaves it out: such an entry would match no request.';
  }
  return undefined;
}

/**
 * A key with one of these words in its name, in any case, is refused
 * (plan repository, ADR 0093). The rule for unknown keys would refuse it
 * anyway; this one exists for its message, and so that a key added later
 * cannot bring a secret into a file that is committed.
 */
const SECRET_KEY = /url|password|secret|token|credential/i;
const CONNECTION_STRING = /^postgres(?:ql)?:\/\//i;

/** Deeper than any configuration is. Past it nothing is read, so a value that contains itself ends. */
const MAX_DEPTH = 16;

/**
 * The value check of the project configuration (plan repository, ADR 0093).
 *
 * It checks the locales, the default locale, that no key is unknown and
 * that nothing in the file looks like a secret, and returns every problem it
 * finds; an empty array means the configuration is valid. It does not look
 * inside the collections: that is `validateCollections`. Like that check
 * it does not throw, read files or touch the database, and it does not
 * trust its input to have the shape the types describe.
 *
 * No message repeats a value. A value that is refused here may be a
 * secret, and the messages end up in the logs of CI.
 */
export function validateConfig(config: unknown): ConfigProblem[] {
  const problems: ConfigProblem[] = [];
  const report = (path: string, code: ErrorCode, message: string): void => {
    problems.push({ collection: CONFIG_PROBLEM_OWNER, path, code, message });
  };

  if (!isPlainObject(config)) {
    report(
      '',
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      'The configuration is an object: defineConfig({ locales, defaultLocale, timeZone, collections }).',
    );
    return problems;
  }

  const secretKeys = new Set<string>();
  const findSecrets = (value: unknown, path: string, depth: number): void => {
    if (depth > MAX_DEPTH) return;
    if (typeof value === 'string') {
      if (CONNECTION_STRING.test(value)) {
        report(
          path,
          ERROR_CODES.CONFIG_SECRET_IN_CONFIGURATION,
          'This value is a connection string. The configuration is committed and is the same in every environment; a connection string comes from the environment only, in DATABASE_ADMIN_URL and the variables like it.',
        );
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((element: unknown, index) => {
        findSecrets(element, `${path}[${index}]`, depth + 1);
      });
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    for (const [key, inner] of Object.entries(value)) {
      const innerPath = path === '' ? key : `${path}.${key}`;
      if (SECRET_KEY.test(key)) {
        if (path === '') secretKeys.add(key);
        report(
          innerPath,
          ERROR_CODES.CONFIG_SECRET_IN_CONFIGURATION,
          `"${shownKey(key)}" is a name for a secret or an address. The configuration is committed and is the same in every environment; connection strings, keys and tokens come from the environment only.`,
        );
        continue;
      }
      // The definitions are not settings: a field may well be named "token".
      if (path === '' && key === 'collections') continue;
      findSecrets(inner, innerPath, depth + 1);
    }
  };
  findSecrets(config, '', 0);

  for (const key of Object.keys(config)) {
    if (KNOWN_KEYS.includes(key) || secretKeys.has(key)) continue;
    report(
      key,
      ERROR_CODES.CONFIG_UNKNOWN_OPTION,
      `The configuration has no option "${shownKey(key)}". Its options: ${quoteList(KNOWN_KEYS)}.`,
    );
  }

  const { locales, defaultLocale, timeZone, collections, delivery } = config;

  if (delivery !== undefined) {
    if (!isPlainObject(delivery)) {
      report(
        'delivery',
        ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
        '"delivery" is an object: delivery: { corsOrigins: ["https://shop.example"] }.',
      );
    } else {
      for (const key of Object.keys(delivery)) {
        if (DELIVERY_KEYS.includes(key) || SECRET_KEY.test(key)) continue;
        report(
          `delivery.${shownKey(key)}`,
          ERROR_CODES.CONFIG_UNKNOWN_OPTION,
          `"delivery" has no option "${shownKey(key)}". Its options: ${quoteList(DELIVERY_KEYS)}.`,
        );
      }
      const origins: unknown = delivery['corsOrigins'];
      if (origins !== undefined) {
        if (!Array.isArray(origins) || origins.length > MAX_ORIGINS) {
          report(
            'delivery.corsOrigins',
            ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
            `"corsOrigins" is a list of at most ${MAX_ORIGINS} origins, for example corsOrigins: ["https://shop.example"]. An empty list, or none, means that no page of another origin reads the delivery API from a browser.`,
          );
        } else {
          const seen = new Set<string>();
          origins.forEach((origin: unknown, index) => {
            const path = `delivery.corsOrigins[${index}]`;
            const problem = originProblem(origin);
            if (problem !== undefined) {
              report(path, ERROR_CODES.CONFIG_INVALID_OPTION_VALUE, problem);
            } else if (typeof origin === 'string') {
              if (seen.has(origin)) {
                report(
                  path,
                  ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
                  'This origin is listed twice.',
                );
              }
              seen.add(origin);
            }
          });
        }
      }
    }
  }
  let validLocales: string[] | undefined;

  if (locales === undefined) {
    report(
      'locales',
      ERROR_CODES.CONFIG_MISSING_OPTION,
      "\"locales\" is missing: the locales of the project, at least one, for example locales: ['hr', 'en'].",
    );
  } else if (!Array.isArray(locales) || locales.length === 0) {
    report(
      'locales',
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      "\"locales\" is a list of at least one locale, for example locales: ['hr', 'en'].",
    );
  } else {
    const seen = new Set<string>();
    const before = problems.length;
    locales.forEach((locale: unknown, index) => {
      const path = `locales[${index}]`;
      if (typeof locale !== 'string' || !LOCALE_SHAPE.test(locale)) {
        report(
          path,
          ERROR_CODES.CONFIG_INVALID_LOCALE,
          `This is not a locale. A locale is ${LOCALE_SHAPE_IN_WORDS}.`,
        );
      } else if (seen.has(locale)) {
        report(
          path,
          ERROR_CODES.CONFIG_DUPLICATE_LOCALE,
          `The locale "${locale}" is listed twice.`,
        );
      } else {
        seen.add(locale);
      }
    });
    // The default locale is judged only against a list that is in order.
    if (problems.length === before) validLocales = [...seen];
  }

  if (defaultLocale === undefined) {
    report(
      'defaultLocale',
      ERROR_CODES.CONFIG_MISSING_OPTION,
      '"defaultLocale" is missing: the one of "locales" in which a field that is required always must have a value.',
    );
  } else if (typeof defaultLocale !== 'string') {
    report(
      'defaultLocale',
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      '"defaultLocale" is one locale, written as a string.',
    );
  } else if (validLocales !== undefined && !validLocales.includes(defaultLocale)) {
    report(
      'defaultLocale',
      ERROR_CODES.CONFIG_UNKNOWN_LOCALE,
      `The default locale is not one of the locales of the project: ${quoteList(validLocales)}.`,
    );
  }

  if (timeZone === undefined) {
    report(
      'timeZone',
      ERROR_CODES.CONFIG_MISSING_OPTION,
      '"timeZone" is missing: the time zone of the project, for example timeZone: \'Europe/Zagreb\'.',
    );
  } else if (!isTimeZoneName(timeZone)) {
    // What was written is not repeated: it is not a name, and may be anything.
    report(
      'timeZone',
      ERROR_CODES.CONFIG_INVALID_TIME_ZONE,
      `This is not a time zone a project may have. It is ${TIME_ZONE_IN_WORDS}, written exactly so; an abbreviation such as "CET" and an offset such as "+01:00" are none.`,
    );
  }

  if (collections === undefined) {
    report(
      'collections',
      ERROR_CODES.CONFIG_MISSING_OPTION,
      '"collections" is missing: the list of the definitions the configuration imports, for example collections: [articles].',
    );
  } else if (!Array.isArray(collections)) {
    report(
      'collections',
      ERROR_CODES.CONFIG_INVALID_OPTION_VALUE,
      '"collections" is a list of definitions, for example collections: [articles].',
    );
  }

  return problems;
}
