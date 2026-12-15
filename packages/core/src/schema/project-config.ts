import type { CollectionDefinition } from './collection-definition.ts';

/** The name of the configuration file, in the root of a project (plan repository, ADR 0093). */
export const CONFIG_FILE_NAME = 'skelacms.config.ts';

/**
 * The configuration of a project (plan repository, ADR 0093): what the
 * tooling and the server must agree on. It is the same in every
 * environment and holds no secret; what differs between a laptop and
 * production comes from the environment.
 */
export interface ProjectConfig {
  /** The locales of the project, at least one. */
  readonly locales: readonly string[];
  /** The locale in which `required: 'always'` holds (ADR 0059). One of `locales`. */
  readonly defaultLocale: string;
  /**
   * The time zone of the project (ADR 0152, 0161): "UTC", or a place such
   * as "Europe/Zagreb". It decides what "today" is and in which zone the
   * admin shows a time; what is stored and what the APIs carry stays UTC.
   */
  readonly timeZone: string;
  /** The collections, each imported from its definition file. */
  readonly collections: readonly CollectionDefinition[];
  /** Settings of the delivery API. */
  readonly delivery?: DeliveryConfig;
}

/** What the project says about its delivery API (ADR 0101). */
export interface DeliveryConfig {
  /**
   * The origins whose pages may read the delivery API from a browser:
   * `https://shop.example`, or `http://localhost:5173` on a loopback
   * address. None by default. An entry is a whole origin, compared as a
   * string: there is no `*` and no pattern.
   */
  readonly corsOrigins?: readonly string[];
}

/**
 * Declares the configuration of a project. It returns its argument
 * unchanged, as `defineCollection` does: the tools read the file from its
 * text and never import it (ADR 0045), so anything this function did to the
 * value would be seen by the server and by nothing else.
 *
 * The file must contain literals only, and name its collections by
 * imports. That, and everything else TypeScript cannot express, is checked
 * by `skelacms schema check`.
 */
export function defineConfig<const Locales extends readonly [string, ...string[]]>(config: {
  readonly locales: Locales;
  readonly defaultLocale: Locales[number];
  readonly timeZone: string;
  readonly collections: readonly CollectionDefinition[];
  readonly delivery?: DeliveryConfig;
}): ProjectConfig {
  return config;
}
