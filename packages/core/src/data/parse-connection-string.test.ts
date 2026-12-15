import { inspect } from 'node:util';

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'vitest';

import { CmsError } from '../errors/cms-error.ts';
import { parseConnectionString } from './parse-connection-string.ts';

const PASSWORD = 'hunter2-s3cret';

/** Everything a log or a terminal could show of a value. */
function everythingShownOf(value: unknown): string {
  const seen: unknown[] = [];
  for (let current = value; current instanceof Error; current = current.cause) {
    seen.push(
      current.message,
      current.stack,
      JSON.stringify(current),
      JSON.stringify(current, Object.getOwnPropertyNames(current)),
    );
  }
  return [inspect(value, { depth: 10, showHidden: true, getters: true }), ...seen].join('\n');
}

function failureOf(action: () => unknown): CmsError {
  try {
    action();
  } catch (error) {
    if (error instanceof CmsError) return error;
    throw error;
  }
  throw new Error('Expected a CmsError.');
}

describe('a connection string that can be used', () => {
  const address = parseConnectionString(
    `postgres://acme_deploy:${PASSWORD}@db.example.com:5433/acme?sslmode=verify-full`,
    'DATABASE_OWNER_URL',
  );

  test('gives the user, the database and a form that is safe to print', () => {
    expect(address.user).toBe('acme_deploy');
    expect(address.database).toBe('acme');
    expect(address.redacted).toBe('postgres://acme_deploy:***@db.example.com:5433/acme');
  });

  test('does not show the password when it is printed or serialized', () => {
    expect(everythingShownOf(address)).not.toContain(PASSWORD);
    expect(JSON.stringify(address)).not.toContain(PASSWORD);
  });

  test('decodes the user and the database', () => {
    const encoded = parseConnectionString('postgresql://a%40b@localhost/my%2Ddb', 'X');

    expect(encoded.user).toBe('a@b');
    expect(encoded.database).toBe('my-db');
    expect(encoded.redacted).toBe('postgres://a%40b@localhost/my%2Ddb');
  });

  test('removes the password from an error of the connection, also in its encoded form', () => {
    const withEncoded = parseConnectionString('postgres://app:p%40ss%2Fword@localhost/acme', 'X');
    const original = Object.assign(
      new Error('auth failed for postgres://app:p%40ss%2Fword@localhost/acme with p@ss/word'),
      { input: 'postgres://app:p%40ss%2Fword@localhost/acme' },
    );

    const shown = everythingShownOf(withEncoded.withoutSecrets(original));

    expect(shown).not.toContain('p@ss/word');
    expect(shown).not.toContain('p%40ss%2Fword');
  });

  test.each([
    'host=%2Fvar%2Frun%2Fpostgresql',
    'sslmode=disable',
    'sslmode=verify-full',
    'sslrootcert=/etc/ca.pem',
    'application_name=skelacms',
  ])('may carry the parameter %s', (parameter) => {
    expect(parseConnectionString(`postgres://app@localhost/acme?${parameter}`, 'X').user).toBe(
      'app',
    );
  });
});

describe('the parameters of a connection string (ADR 0096)', () => {
  // The driver takes a parameter of the string over an option of the pool.
  test.each([
    'statement_timeout=0',
    'lock_timeout=0',
    'idle_in_transaction_session_timeout=0',
    'query_timeout=0',
    'connectionTimeoutMillis=0',
    'connect_timeout=0',
    'options=-c%20statement_timeout%3D0',
    'max=1000',
    'idleTimeoutMillis=1',
    'types=x',
    'ssl=false',
    'uselibpqcompat=true',
    'client_encoding=LATIN1',
    // The time zone and the date style of a session are ours (ADR 0160).
    'TimeZone=Asia/Tokyo',
    'timezone=Asia/Tokyo',
    'DateStyle=German',
    'port=5433',
    'user=postgres',
    'dbname=other',
    'STATEMENT_TIMEOUT=0',
  ])('"%s" is refused: a parameter cannot lift a limit of the server', (parameter) => {
    const error = failureOf(() =>
      parseConnectionString(
        `postgres://app:${PASSWORD}@localhost/acme?sslmode=verify-full&${parameter}`,
        'DATABASE_ADMIN_URL',
      ),
    );

    expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
    expect(error.message).toContain(
      `"${parameter.split('=')[0] ?? ''}" is not a parameter it may carry`,
    );
    expect(everythingShownOf(error)).not.toContain(PASSWORD);
  });

  test('a password given as a parameter is refused, and neither it nor a strange name is shown', () => {
    for (const parameter of [`password=${PASSWORD}`, `${PASSWORD}=1`, `pass%20word=${PASSWORD}`]) {
      const error = failureOf(() =>
        parseConnectionString(`postgres://app@localhost/acme?${parameter}`, 'X'),
      );

      expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
      expect(everythingShownOf(error)).not.toContain(PASSWORD);
    }
  });
});

describe('a connection string that cannot be used', () => {
  test.each([
    ['not a URL at all', `acme_deploy:${PASSWORD}`],
    ['a port that is not a number', `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`],
    ['a broken escape', `postgres://acme_deploy:${PASSWORD}%E0%A4%A@localhost/acme`],
    ['another protocol', `mysql://acme_deploy:${PASSWORD}@localhost/acme`],
    ['no user', `postgres://:${PASSWORD}@localhost/acme`],
    ['no database', `postgres://acme_deploy:${PASSWORD}@localhost`],
  ])('is refused with a code: %s', (_name, text) => {
    const error = failureOf(() => parseConnectionString(text, 'DATABASE_OWNER_URL'));

    expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
    expect(error.message).toContain('DATABASE_OWNER_URL');
    expect(error.details).toEqual({ from: 'DATABASE_OWNER_URL' });
  });

  test.each([
    ['not a URL at all', `acme_deploy:${PASSWORD}`],
    ['a port that is not a number', `postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`],
    ['a broken escape', `postgres://acme_deploy:${PASSWORD}%E0%A4%A@localhost/acme`],
    ['another protocol', `mysql://acme_deploy:${PASSWORD}@localhost/acme`],
    ['no database', `postgres://acme_deploy:${PASSWORD}@localhost`],
  ])('and the password is in none of the message, the details and the cause: %s', (_name, text) => {
    const error = failureOf(() => parseConnectionString(text, 'DATABASE_OWNER_URL'));

    // The error of Node's URL parser keeps the whole text in "input".
    // It must not travel along as the cause.
    expect(error.cause).toBeUndefined();
    expect(everythingShownOf(error)).not.toContain(PASSWORD);
  });

  test("the URL parser's own error would have shown it, which is why it is dropped", () => {
    let thrown: unknown;
    try {
      new URL(`postgres://acme_deploy:${PASSWORD}@localhost:54x3/acme`);
    } catch (error) {
      thrown = error;
    }

    expect(everythingShownOf(thrown)).toContain(PASSWORD);
  });
});

describe('TLS to the database (ADR 0104, 0107)', () => {
  const folder = mkdtempSync(join(tmpdir(), 'skelacms-ca-'));
  const CA = join(folder, 'ca.pem');
  writeFileSync(CA, '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n');
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const parse = (
    rest: string,
    settings = { withoutTls: false, caFile: undefined as string | undefined },
  ) => parseConnectionString(`postgres://app:${PASSWORD}@${rest}`, 'DATABASE_ADMIN_URL', settings);

  test('port 0 is refused: the driver would take it as no port, and read one from the environment', () => {
    expect(failureOf(() => parse('localhost:0/shop')).message).toContain('its port is 0');
  });

  test('a database on another host is verified, with or without sslmode=verify-full', () => {
    expect(parse('db.example.com/shop')).toMatchObject({ local: false, tls: 'verified' });
    expect(parse('db.example.com/shop?sslmode=verify-full')).toMatchObject({
      local: false,
      tls: 'verified',
    });
    expect(parse('10.0.0.5:6432/shop').tls).toBe('verified');
  });

  test.each(['disable', 'allow', 'prefer', 'require', 'verify-ca'])(
    'sslmode=%s for another host is DB_TLS_REQUIRED, which says what to write and shows no password',
    (sslmode) => {
      const error = failureOf(() => parse(`db.example.com/shop?sslmode=${sslmode}`));

      expect(error.code).toBe('DB_TLS_REQUIRED');
      expect(error.details).toEqual({ from: 'DATABASE_ADMIN_URL', sslmode });
      expect(error.message).toContain('sslmode=verify-full');
      expect(error.message).toContain('SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true');
      expect(everythingShownOf(error)).not.toContain(PASSWORD);
      expect(everythingShownOf(error)).not.toContain('db.example.com');
    },
  );

  test.each([
    'localhost./shop',
    'localhost.example.com/shop',
    '127.0.0.1.example.com/shop',
    '0.0.0.0/shop',
    '[::]/shop',
    '[::ffff:127.0.0.1]/shop',
    '127.1/shop',
  ])('%s is another host: without TLS it is refused', (rest) => {
    expect(parse(rest)).toMatchObject({ local: false, tls: 'verified' });
    expect(failureOf(() => parse(`${rest}?sslmode=disable`)).code).toBe('DB_TLS_REQUIRED');
  });

  test.each([
    'localhost/shop',
    'LOCALHOST:5433/shop',
    '127.0.0.1/shop',
    '127.0.0.2/shop',
    '[::1]/shop',
  ])('%s is this machine: no TLS unless the string asks for it, and nothing is refused', (rest) => {
    expect(parse(rest)).toMatchObject({ local: true, tls: 'none' });
    expect(parse(`${rest}?sslmode=disable`).tls).toBe('none');
    expect(parse(`${rest}?sslmode=prefer`).tls).toBe('none');
    expect(parse(`${rest}?sslmode=require`).tls).toBe('unverified');
    expect(parse(`${rest}?sslmode=verify-ca`).tls).toBe('authority');
    expect(parse(`${rest}?sslmode=verify-full`).tls).toBe('verified');
  });

  test('the unsafe setting accepts another host without TLS, and does not weaken verify-full', () => {
    const unsafe = { withoutTls: true, caFile: undefined };

    expect(parse('db.internal/shop', unsafe)).toMatchObject({ local: false, tls: 'none' });
    expect(parse('db.internal/shop?sslmode=require', unsafe).tls).toBe('unverified');
    expect(parse('db.internal/shop?sslmode=verify-full', unsafe).tls).toBe('verified');
  });

  test.each(['verify_full', 'VERIFY-FULL', 'no-verify', ''])(
    'the unknown sslmode %j is refused, also for this machine, and is not shown',
    (sslmode) => {
      const error = failureOf(() => parse(`localhost/shop?sslmode=${sslmode}`));

      expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
      expect(error.message).toContain('disable, allow, prefer, require, verify-ca, verify-full');
    },
  );

  describe('the parameter "host"', () => {
    test('names a Unix socket, which is this machine and has no TLS', () => {
      expect(parse('localhost/shop?host=/var/run/postgresql')).toMatchObject({
        local: true,
        tls: 'none',
      });
    });

    test.each([
      'localhost/shop?host=db.example.com',
      'localhost/shop?host=10.0.0.5',
      'localhost/shop?host=',
      'localhost/shop?host=var/run',
      '127.0.0.1/shop?host=evil.example.com&sslmode=disable',
    ])('%s is refused: the host that is judged is the host that is dialled', (rest) => {
      const error = failureOf(() => parse(rest));

      expect(error.code).toBe('DB_INVALID_CONNECTION_STRING');
      expect(error.message).toContain('names a Unix socket');
      expect(everythingShownOf(error)).not.toContain('example.com');
    });

    test('with a socket the host of the URL is localhost, and TLS is not asked for', () => {
      expect(
        failureOf(() => parse('db.example.com/shop?host=/var/run/postgresql')).message,
      ).toContain('the host of the URL is localhost');
      expect(
        failureOf(() => parse('localhost/shop?host=/var/run/postgresql&sslmode=verify-full'))
          .message,
      ).toContain('TLS on a Unix socket');
    });

    test('a parameter given twice is refused: the first could be judged and the second used', () => {
      for (const rest of [
        'localhost/shop?host=/a&host=/b',
        'db.example.com/shop?sslmode=verify-full&sslmode=disable',
      ]) {
        expect(failureOf(() => parse(rest)).message).toContain('gives a parameter twice');
      }
    });
  });

  describe('the certificate authority', () => {
    test('is read from sslrootcert, or from the setting, where a certificate is verified', () => {
      expect(parse(`db.example.com/shop?sslrootcert=${encodeURIComponent(CA)}`).tls).toBe(
        'verified',
      );
      expect(parse('db.example.com/shop', { withoutTls: false, caFile: CA }).tls).toBe('verified');
    });

    test('a file that cannot be read stops, naming where the path came from and not the path', () => {
      const missing = join(folder, 'missing-s3cret-name.pem');
      const fromString = failureOf(() =>
        parse(`db.example.com/shop?sslrootcert=${encodeURIComponent(missing)}`),
      );
      const fromSetting = failureOf(() =>
        parse('db.example.com/shop', { withoutTls: false, caFile: missing }),
      );

      expect(fromString.code).toBe('DB_INVALID_CONNECTION_STRING');
      expect(fromString.message).toContain('named by sslrootcert, cannot be read');
      expect(fromSetting.message).toContain('named by SKELACMS_DATABASE_CA_FILE, cannot be read');
      expect(everythingShownOf(fromString) + everythingShownOf(fromSetting)).not.toContain(
        'missing-s3cret-name',
      );
    });

    test('a file that holds no certificate stops, and its content is not shown', () => {
      const notACertificate = join(folder, 'key.pem');
      writeFileSync(
        notACertificate,
        '-----BEGIN PRIVATE KEY-----\nTajna4711\n-----END PRIVATE KEY-----\n',
      );
      const error = failureOf(() =>
        parse('db.example.com/shop', { withoutTls: false, caFile: notACertificate }),
      );

      expect(error.message).toContain('holds no certificate');
      expect(everythingShownOf(error)).not.toContain('Tajna4711');
    });

    test('is not read where nothing is verified', () => {
      const missing = join(folder, 'missing.pem');

      expect(parse('localhost/shop', { withoutTls: false, caFile: missing }).tls).toBe('none');
      expect(
        parse('localhost/shop?sslmode=require', { withoutTls: false, caFile: missing }).tls,
      ).toBe('unverified');
    });
  });

  describe('a server that has no TLS', () => {
    // What PostgreSQL without TLS does: it answers the request for TLS with "N".
    async function serverWithoutTls(): Promise<{
      port: number;
      received: Buffer[];
      close: () => void;
    }> {
      const received: Buffer[] = [];
      const sockets: Socket[] = [];
      const server = createServer((socket) => {
        sockets.push(socket);
        socket.on('error', () => undefined);
        socket.on('data', (data) => {
          received.push(data);
          if (received.length === 1) socket.write('N');
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const address = server.address();
      if (address === null || typeof address === 'string') throw new Error('No port.');
      return {
        port: address.port,
        received,
        close: () => {
          for (const socket of sockets) socket.destroy();
          server.close();
        },
      };
    }

    test.each(['require', 'verify-ca', 'verify-full'])(
      'sslmode=%s: the connection fails, and neither the user nor the password is sent in the clear',
      async (sslmode) => {
        const server = await serverWithoutTls();
        try {
          const address = parseConnectionString(
            `postgres://tls_only_user:${PASSWORD}@127.0.0.1:${server.port}/shop?sslmode=${sslmode}`,
            'DATABASE_ADMIN_URL',
          );
          const error = await address.connect().then(
            () => undefined,
            (caught: unknown) => caught,
          );

          expect(error).toBeInstanceOf(CmsError);
          expect((error as CmsError).code).toBe('DB_CONNECTION_FAILED');
          const sent = Buffer.concat(server.received).toString('latin1');
          // Eight bytes: the request for TLS, and nothing after the refusal.
          expect(Buffer.concat(server.received)).toHaveLength(8);
          expect(sent).not.toContain('tls_only_user');
          expect(sent).not.toContain(PASSWORD);
        } finally {
          server.close();
        }
      },
    );
  });
});
