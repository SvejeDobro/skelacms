import { inspect } from 'node:util';

import { describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { readEnvironment } from './read-environment.ts';

function refusal(variables: Record<string, string | undefined>): CmsError {
  try {
    readEnvironment(variables);
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a refusal, and the environment was accepted.');
}

const variablesOf = (error: CmsError): unknown =>
  (error.details as { problems: { variable: string }[] }).problems.map(
    (problem) => problem.variable,
  );

describe('SKELACMS_ENV (ADR 0094)', () => {
  test('not set means production', () => {
    expect(readEnvironment({})).toEqual({
      name: 'production',
      isDevelopment: false,
      migrateOnStart: false,
    });
  });

  test.each(['development', 'test', 'production'] as const)('"%s" is accepted', (name) => {
    expect(readEnvironment({ SKELACMS_ENV: name }).name).toBe(name);
  });

  test('only development is development: test is as strict as production', () => {
    expect(readEnvironment({ SKELACMS_ENV: 'development' }).isDevelopment).toBe(true);
    expect(readEnvironment({ SKELACMS_ENV: 'test' }).isDevelopment).toBe(false);
    expect(readEnvironment({ SKELACMS_ENV: 'production' }).isDevelopment).toBe(false);
  });

  test.each([
    'dev',
    'prod',
    'Production',
    'DEVELOPMENT',
    'development ',
    ' production',
    'staging',
    '',
    'true',
    'development\n',
  ])('%j stops the server: it is neither production nor development', (value) => {
    const error = refusal({ SKELACMS_ENV: value });

    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
    expect(variablesOf(error)).toEqual(['SKELACMS_ENV']);
    expect(error.message).toContain('"development", "test" or "production"');
  });

  test('NODE_ENV is not read', () => {
    expect(readEnvironment({ NODE_ENV: 'development' }).name).toBe('production');
    expect(readEnvironment({ NODE_ENV: 'nonsense', SKELACMS_ENV: 'test' }).name).toBe('test');
  });
});

describe('SKELACMS_MIGRATE_ON_START (ADR 0094)', () => {
  test('in development it is on unless it says false', () => {
    expect(readEnvironment({ SKELACMS_ENV: 'development' }).migrateOnStart).toBe(true);
    expect(
      readEnvironment({ SKELACMS_ENV: 'development', SKELACMS_MIGRATE_ON_START: 'false' })
        .migrateOnStart,
    ).toBe(false);
  });

  test.each(['test', 'production', undefined])('in %s it is off unless it says true', (name) => {
    const base = name === undefined ? {} : { SKELACMS_ENV: name };

    expect(readEnvironment(base).migrateOnStart).toBe(false);
    expect(readEnvironment({ ...base, SKELACMS_MIGRATE_ON_START: 'true' }).migrateOnStart).toBe(
      true,
    );
    expect(readEnvironment({ ...base, SKELACMS_MIGRATE_ON_START: 'false' }).migrateOnStart).toBe(
      false,
    );
  });

  test.each(['1', '0', 'yes', 'TRUE', 'True', 'on', '', ' true'])(
    '%j stops the server',
    (value) => {
      const error = refusal({ SKELACMS_ENV: 'development', SKELACMS_MIGRATE_ON_START: value });

      expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
      expect(variablesOf(error)).toEqual(['SKELACMS_MIGRATE_ON_START']);
    },
  );
});

describe('what a refusal says', () => {
  test('every problem is reported, not the first', () => {
    const error = refusal({ SKELACMS_ENV: 'prod', SKELACMS_MIGRATE_ON_START: 'yes' });

    expect(variablesOf(error)).toEqual(['SKELACMS_ENV', 'SKELACMS_MIGRATE_ON_START']);
  });

  test('the value of a variable is never repeated: it may be a secret pasted into the wrong line', () => {
    const SECRET = 'postgres://app:hunter2-s3cret@db.example/shop';
    const error = refusal({ SKELACMS_ENV: SECRET, SKELACMS_MIGRATE_ON_START: SECRET });
    const everything = inspect(error, { depth: 20, showHidden: true }) + JSON.stringify(error);

    expect(everything).not.toContain('hunter2');
    expect(everything).not.toContain('db.example');
  });
});
