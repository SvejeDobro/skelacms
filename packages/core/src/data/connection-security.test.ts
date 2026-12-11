import { describe, expect, test } from 'vitest';

import { decideTls, isLocalHost, SSL_MODES } from './connection-security.ts';

/** The hostname as the URL parser gives it, which is what the rule reads. */
const hostnameOf = (host: string): string => new URL(`postgres://app@${host}/shop`).hostname;

describe('whether a host is this machine (ADR 0107)', () => {
  test.each([
    'localhost',
    'LOCALHOST',
    'LocalHost',
    '127.0.0.1',
    '127.0.0.2',
    '127.255.255.255',
    '127.10.0.200',
    '[::1]',
    '[0:0:0:0:0:0:0:1]',
    '[0000:0000:0000:0000:0000:0000:0000:0001]',
    'localhost:5433',
    '[::1]:5433',
  ])('%s is', (host) => {
    expect(isLocalHost(hostnameOf(host))).toBe(true);
  });

  test.each([
    // The traps: names that only look local.
    'localhost.',
    'localhost.example.com',
    'db.localhost',
    'localhost.localdomain',
    'localhost4',
    '127.0.0.1.example.com',
    '127.0.0.1.',
    'xn--localhost-',
    // Other spellings of a loopback address: one spelling is enough.
    '127.1',
    '127.0.1',
    '0x7f.0.0.1',
    '0177.0.0.1',
    '2130706433',
    '127.0.0.01',
    '127.0.0.256',
    '127.0.0.1.1',
    '[::ffff:127.0.0.1]',
    '[::ffff:7f00:1]',
    '[::127.0.0.1]',
    // Addresses to listen on, not hosts.
    '0.0.0.0',
    '[::]',
    '0',
    // Everything else.
    '128.0.0.1',
    '126.0.0.1',
    '1.127.0.0',
    '10.0.0.5',
    '192.168.1.10',
    '[::2]',
    '[fe80::1]',
    'db',
    'db.example.com',
    'host.docker.internal',
  ])('%s is not', (host) => {
    expect(isLocalHost(hostnameOf(host))).toBe(false);
  });

  test('nothing is looked up: the answer is there at once, for a name no resolver knows', () => {
    expect(isLocalHost('this-name-resolves-nowhere.invalid')).toBe(false);
    expect(isLocalHost('')).toBe(false);
  });
});

describe('what sslmode gives (ADR 0104, 0107)', () => {
  const other = { local: false, socket: false, withoutTls: false };
  const local = { local: true, socket: false, withoutTls: false };

  test('the list of modes is the six of PostgreSQL', () => {
    expect(SSL_MODES).toEqual([
      'disable',
      'allow',
      'prefer',
      'require',
      'verify-ca',
      'verify-full',
    ]);
  });

  describe('a host that is not local', () => {
    test('no sslmode means verified TLS', () => {
      expect(decideTls({ ...other, sslmode: undefined })).toEqual({ level: 'verified' });
    });

    test('verify-full is verified TLS', () => {
      expect(decideTls({ ...other, sslmode: 'verify-full' })).toEqual({ level: 'verified' });
    });

    test.each(['disable', 'allow', 'prefer', 'require', 'verify-ca'])(
      '%s is refused: it means less than verified TLS',
      (sslmode) => {
        expect(decideTls({ ...other, sslmode })).toEqual({ refused: 'required' });
      },
    );

    test.each([
      [undefined, 'none'],
      ['disable', 'none'],
      ['allow', 'none'],
      ['prefer', 'none'],
      ['require', 'unverified'],
      ['verify-ca', 'authority'],
      ['verify-full', 'verified'],
    ])('with the unsafe setting, %s gives "%s", as for a local host', (sslmode, level) => {
      expect(decideTls({ ...other, withoutTls: true, sslmode })).toEqual({ level });
    });
  });

  describe('a local host', () => {
    test.each([
      [undefined, 'none'],
      ['disable', 'none'],
      ['allow', 'none'],
      ['prefer', 'none'],
      ['require', 'unverified'],
      ['verify-ca', 'authority'],
      ['verify-full', 'verified'],
    ])('%s gives "%s", and nothing is refused', (sslmode, level) => {
      expect(decideTls({ ...local, sslmode })).toEqual({ level });
    });
  });

  describe('a Unix socket', () => {
    const socket = { local: true, socket: true, withoutTls: false };

    test.each([undefined, 'disable'])('%s is no TLS', (sslmode) => {
      expect(decideTls({ ...socket, sslmode })).toEqual({ level: 'none' });
    });

    test.each(['allow', 'prefer', 'require', 'verify-ca', 'verify-full'])(
      '%s is refused: there is no TLS on a socket, and saying so would be a lie',
      (sslmode) => {
        expect(decideTls({ ...socket, sslmode })).toEqual({ refused: 'socket' });
      },
    );
  });

  test.each(['', 'verify_full', 'VERIFY-FULL', 'verify-full ', 'no-verify', 'true', 'on', '1'])(
    'the unknown mode %j is refused for every host, with or without the setting',
    (sslmode) => {
      for (const where of [
        other,
        local,
        { ...other, withoutTls: true },
        { ...local, socket: true },
      ]) {
        expect(decideTls({ ...where, sslmode })).toEqual({ refused: 'unknown' });
      }
    },
  );
});
