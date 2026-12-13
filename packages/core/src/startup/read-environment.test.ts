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
      host: '127.0.0.1',
      port: 3000,
      adminWithoutLoginOnNetwork: false,
      allowedHosts: [],
      deliveryRateLimit: 600,
      trustedProxies: [],
      logLevel: 'info',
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

describe('SKELACMS_HOST and SKELACMS_PORT (ADR 0095)', () => {
  test.each(['development', 'test', 'production', undefined])(
    'in %s the server listens on 127.0.0.1 unless it is told otherwise',
    (name) => {
      const environment = readEnvironment({ SKELACMS_ENV: name });

      expect(environment.host).toBe('127.0.0.1');
      expect(environment.port).toBe(3000);
      expect(environment.adminWithoutLoginOnNetwork).toBe(false);
    },
  );

  test.each(['127.0.0.1', '::1', 'localhost'])(
    'in development %s is a loopback host and needs no setting',
    (host) => {
      const environment = readEnvironment({ SKELACMS_ENV: 'development', SKELACMS_HOST: host });

      expect(environment.host).toBe(host);
      expect(environment.adminWithoutLoginOnNetwork).toBe(false);
    },
  );

  // The list is read as text and is closed: what "also means this machine" is not on it.
  test.each([
    '0.0.0.0',
    '::',
    '192.168.1.10',
    '10.0.0.5',
    '127.0.0.2',
    '::ffff:127.0.0.1',
    '0:0:0:0:0:0:0:1',
  ])('in development the host %s stops the server: the admin API has no login', (host) => {
    const error = refusal({ SKELACMS_ENV: 'development', SKELACMS_HOST: host });

    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
    expect(variablesOf(error)).toEqual(['SKELACMS_HOST']);
    expect(error.message).toContain('has no login');
    expect(error.message).toContain('SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK=true');
  });

  test('the unsafe setting accepts such a host, and the environment says so', () => {
    const environment = readEnvironment({
      SKELACMS_ENV: 'development',
      SKELACMS_HOST: '0.0.0.0',
      SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
      SKELACMS_ALLOWED_HOSTS: 'cms.dev.internal',
    });

    expect(environment.host).toBe('0.0.0.0');
    expect(environment.adminWithoutLoginOnNetwork).toBe(true);
  });

  test('"false" for the unsafe setting is the same as leaving it out', () => {
    const error = refusal({
      SKELACMS_ENV: 'development',
      SKELACMS_HOST: '0.0.0.0',
      SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'false',
    });

    expect(variablesOf(error)).toEqual(['SKELACMS_HOST']);
  });

  test.each(['test', 'production', undefined])(
    'in %s any address is accepted: the admin API is not mounted there',
    (name) => {
      const environment = readEnvironment({ SKELACMS_ENV: name, SKELACMS_HOST: '0.0.0.0' });

      expect(environment.host).toBe('0.0.0.0');
      expect(environment.adminWithoutLoginOnNetwork).toBe(false);
    },
  );

  test('the unsafe setting on a loopback host changes nothing', () => {
    expect(
      readEnvironment({
        SKELACMS_ENV: 'development',
        SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
        SKELACMS_ALLOWED_HOSTS: 'cms.dev.internal',
      }).adminWithoutLoginOnNetwork,
    ).toBe(false);
  });

  test.each([
    '',
    'example.com',
    'LOCALHOST',
    '[::1]',
    '127.0.0.1:3000',
    '256.1.1.1',
    '127.1',
    ' 127.0.0.1',
    'fe80::1%eth0',
    'http://localhost',
  ])('the host %j is refused: an IP address or "localhost"', (host) => {
    const error = refusal({ SKELACMS_HOST: host });

    expect(variablesOf(error)).toEqual(['SKELACMS_HOST']);
  });

  test.each(['1', '80', '8080', '65535'])('the port %s is accepted', (port) => {
    expect(readEnvironment({ SKELACMS_PORT: port }).port).toBe(Number(port));
  });

  test.each(['', '0', '65536', '99999', '-1', '3000.5', '0x50', '08080', ' 3000', '3e3', 'http'])(
    'the port %j is refused',
    (port) => {
      const error = refusal({ SKELACMS_PORT: port });

      expect(variablesOf(error)).toEqual(['SKELACMS_PORT']);
    },
  );

  test.each(['1', 'yes', 'TRUE', '', ' true'])(
    'the unsafe setting with the value %j is refused in every environment',
    (value) => {
      for (const name of ['development', 'production']) {
        const error = refusal({
          SKELACMS_ENV: name,
          SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: value,
        });

        expect(variablesOf(error)).toEqual(['SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK']);
      }
    },
  );
});

describe('SKELACMS_LOG_LEVEL (ADR 0103)', () => {
  test.each(['error', 'warn', 'info', 'debug'] as const)('"%s" is accepted', (level) => {
    expect(readEnvironment({ SKELACMS_LOG_LEVEL: level }).logLevel).toBe(level);
  });

  test.each(['trace', 'fatal', 'silent', 'INFO', 'verbose', '', '30', ' info'])(
    '%j stops the server',
    (level) => {
      const error = refusal({ SKELACMS_LOG_LEVEL: level });

      expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
      expect(variablesOf(error)).toEqual(['SKELACMS_LOG_LEVEL']);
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

describe('SKELACMS_ALLOWED_HOSTS (ADR 0111)', () => {
  const onNetwork = (more: Record<string, string | undefined> = {}) => ({
    SKELACMS_ENV: 'development',
    SKELACMS_HOST: '0.0.0.0',
    SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
    ...more,
  });

  test('a development server on the network does not start without it', () => {
    const error = refusal(onNetwork());

    expect(variablesOf(error)).toEqual(['SKELACMS_ALLOWED_HOSTS']);
    expect(error.message).toContain('SKELACMS_ALLOWED_HOSTS=');
  });

  test('with it the server starts, and the hosts are returned in lower case, once each', () => {
    const environment = readEnvironment(
      onNetwork({
        SKELACMS_ALLOWED_HOSTS: 'cms.dev.internal, 192.168.1.20,CMS.dev.internal,[2001:DB8::1]',
      }),
    );

    expect(environment.allowedHosts).toEqual(['cms.dev.internal', '192.168.1.20', '[2001:db8::1]']);
    expect(environment.adminWithoutLoginOnNetwork).toBe(true);
  });

  test.each([
    '',
    ' ',
    '*',
    '*.dev.internal',
    'cms.dev.internal,',
    ',cms.dev.internal',
    'cms.dev.internal,,other',
    'http://cms.dev.internal',
    'cms.dev.internal:3000',
    'cms.dev.internal/admin',
    'user@cms.dev.internal',
    'cms dev internal',
    '2001:db8::1',
    '-cms.dev.internal',
    'cms..internal',
    '.internal',
    Array.from({ length: 21 }, (_, n) => `h${String(n)}.internal`).join(','),
  ])('%j is not a list of hosts, and the server does not start', (value) => {
    const error = refusal(onNetwork({ SKELACMS_ALLOWED_HOSTS: value }));

    expect(variablesOf(error)).toEqual(['SKELACMS_ALLOWED_HOSTS']);
  });

  test('the unsafe setting requires it on a loopback host too', () => {
    expect(variablesOf(refusal(onNetwork({ SKELACMS_HOST: '127.0.0.1' })))).toEqual([
      'SKELACMS_ALLOWED_HOSTS',
    ]);
  });

  test.each([
    [{ SKELACMS_ENV: 'development' }],
    [{ SKELACMS_ENV: 'development', SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'false' }],
    [{ SKELACMS_ENV: 'production' }],
    [{}],
  ])(
    'without the unsafe setting it is refused: it restricts nothing by itself (%j)',
    (variables) => {
      const error = refusal({ ...variables, SKELACMS_ALLOWED_HOSTS: 'cms.dev.internal' });

      expect(variablesOf(error)).toEqual(['SKELACMS_ALLOWED_HOSTS']);
    },
  );

  test('outside development the unsafe setting opens nothing, and the list is not asked for', () => {
    const environment = readEnvironment({
      SKELACMS_ENV: 'production',
      SKELACMS_HOST: '0.0.0.0',
      SKELACMS_UNSAFE_ADMIN_WITHOUT_LOGIN_ON_NETWORK: 'true',
    });

    expect(environment.allowedHosts).toEqual([]);
    expect(environment.adminWithoutLoginOnNetwork).toBe(false);
  });
});

describe('SKELACMS_DELIVERY_RATE_LIMIT (ADR 0102)', () => {
  test('is a number of requests a minute, 600 without the variable', () => {
    expect(readEnvironment({}).deliveryRateLimit).toBe(600);
    expect(readEnvironment({ SKELACMS_DELIVERY_RATE_LIMIT: '1' }).deliveryRateLimit).toBe(1);
    expect(readEnvironment({ SKELACMS_DELIVERY_RATE_LIMIT: '9999999' }).deliveryRateLimit).toBe(
      9_999_999,
    );
  });

  test.each([
    '0',
    '-1',
    'off',
    'false',
    'none',
    'Infinity',
    '',
    ' 600',
    '600.0',
    '6e2',
    '0600',
    '10000000',
  ])('cannot be switched off or written loosely: "%s" stops the server', (value) => {
    const error = refusal({ SKELACMS_DELIVERY_RATE_LIMIT: value });

    expect(variablesOf(error)).toEqual(['SKELACMS_DELIVERY_RATE_LIMIT']);
    expect(error.code).toBe('SERVER_INVALID_ENVIRONMENT');
  });
});

describe('SKELACMS_TRUSTED_PROXIES (ADR 0102, 0113)', () => {
  test('without the variable no proxy is trusted, in every environment', () => {
    for (const name of ['development', 'test', 'production']) {
      expect(readEnvironment({ SKELACMS_ENV: name }).trustedProxies).toEqual([]);
    }
  });

  test('names addresses and ranges', () => {
    expect(
      readEnvironment({ SKELACMS_TRUSTED_PROXIES: '10.0.0.0/8, fd00::/8,2400:cb00::/32' })
        .trustedProxies,
    ).toEqual(['10.0.0.0/8', 'fd00::/8', '2400:cb00::/32']);
  });

  test.each(['true', '*', '0.0.0.0/0', '0.0.0.0/1,128.0.0.0/1', '2000::/8', '::/1', '', 'proxy'])(
    '"%s" stops the server, and the message does not repeat the value',
    (value) => {
      const error = refusal({ SKELACMS_TRUSTED_PROXIES: `${value},203.0.113.77` });

      expect(variablesOf(error)).toEqual(['SKELACMS_TRUSTED_PROXIES']);
      expect(inspect(error, { depth: 8 })).not.toContain('203.0.113.77');
    },
  );
});
