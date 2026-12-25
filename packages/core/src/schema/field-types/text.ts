import { CmsError } from '../../errors/cms-error.ts';
import { ERROR_CODES } from '../../errors/error-codes.ts';
import { MAX_LENGTH_WITH_PATTERN } from '../field-rules.ts';

import type { SchemaPart } from './schema-part.ts';

export const textSchema: SchemaPart<'text'> = {
  rules: (field) => {
    const { minLength, maxLength, pattern } = field;
    // A pattern without a bound on its input must not run, and must not
    // be dropped either: without it the field would accept what its
    // definition forbids. The config validator refuses such a definition,
    // so reaching this is a fault of the program, not of any input.
    if (pattern !== undefined && (maxLength === undefined || maxLength > MAX_LENGTH_WITH_PATTERN)) {
      throw new CmsError(
        ERROR_CODES.CONFIG_PATTERN_WITHOUT_MAX_LENGTH,
        `A field with a pattern needs a maxLength of at most ${MAX_LENGTH_WITH_PATTERN}. ` +
          'This definition did not pass the config validator, which refuses it.',
      );
    }
    return {
      type: 'text',
      ...(minLength === undefined ? {} : { minLength }),
      ...(maxLength === undefined ? {} : { maxLength }),
      ...(pattern === undefined ? {} : { pattern }),
    };
  },
  describeWrite: (rules) => {
    const text = {
      type: ['string', 'null'],
      ...(rules.minLength === undefined ? {} : { minLength: rules.minLength }),
      ...(rules.maxLength === undefined ? {} : { maxLength: rules.maxLength }),
      ...(rules.pattern === undefined ? {} : { pattern: rules.pattern }),
    };
    // An empty text is taken as null, whatever the rules of the field say
    // (plan repository, ADR 0097). The description says so only where a
    // rule would otherwise read as refusing it.
    const refusesEmpty = (rules.minLength ?? 0) > 0 || rules.pattern !== undefined;
    return refusesEmpty ? { anyOf: [{ const: '' }, text] } : text;
  },
  shape: () => ({ type: ['string', 'null'] }),
  graphqlFilter: 'TextFilter',
  graphqlListFilter: undefined,
};
