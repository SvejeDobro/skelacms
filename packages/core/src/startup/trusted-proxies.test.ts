import { describe, expect, test } from 'vitest';

import { trustedProxiesOf } from './trusted-proxies.ts';

// ADR 0113 (plan repository): a range of trusted proxies has a shortest prefix.

describe('what is accepted', () => {
  test.each([
    ['10.0.0.0/8', ['10.0.0.0/8']],
    ['fd00::/8', ['fd00::/8']],
    ['fc00::/7', ['fc00::/7']],
    ['2400:cb00::/32', ['2400:cb00::/32']],
    ['192.168.1.10', ['192.168.1.10/32']],
    ['::1', ['::1/128']],
    ['2001:DB8::1', ['2001:db8::1/128']],
    ['172.16.0.0/12, 10.1.2.3 ,fd12:3456::/48', ['172.16.0.0/12', '10.1.2.3/32', 'fd12:3456::/48']],
    ['10.0.0.1,10.0.0.1/32', ['10.0.0.1/32']],
    ['::ffff:10.0.0.0/104', ['::ffff:10.0.0.0/104']],
    // The other two forms of an IPv4 address in IPv6, by the IPv4 rule: /8 of it is /104.
    ['::10.0.0.0/104', ['::10.0.0.0/104']],
    ['64:ff9b::10.0.0.0/104', ['64:ff9b::10.0.0.0/104']],
    ['64:ff9b::c000:201', ['64:ff9b::c000:201/128']],
  ])('%s', (value, entries) => {
    expect(trustedProxiesOf(value)).toEqual(entries);
  });
});

describe('"trust every proxy" cannot be written', () => {
  test.each([
    // The two halves of IPv4, together and each alone.
    '0.0.0.0/1,128.0.0.0/1',
    '0.0.0.0/1',
    '128.0.0.0/1',
    '0.0.0.0/0',
    '10.0.0.0/7',
    // Much of the public IPv6 internet, and half of all of it.
    '2000::/8',
    '::/1',
    '::/0',
    '2400:cb00::/31',
    // Just outside the unique local range, and wider than it.
    'fc00::/6',
    'fe00::/7',
    'f800::/5',
    // An IPv4 range that is too wide, written as IPv6.
    '::ffff:0.0.0.0/96',
    '::ffff:10.0.0.0/103',
    // And the IPv6 range around the mapped addresses.
    '::ffff:0:0/64',
    '::/64',
    '::/32',
    '::/80',
    '0:0:0:0:0:ffff::/95',
    // The old IPv4-compatible form and NAT64: all of IPv4 again, and too wide a part of it.
    '::/96',
    '::/103',
    '64:ff9b::/96',
    '64:ff9b::/103',
    '64:ff9b::/64',
    '64::/16',
    'true',
    '*',
    'all',
  ])('%s is refused', (value) => {
    expect(trustedProxiesOf(value)).toBeUndefined();
  });

  test('one entry that is refused refuses the list', () => {
    expect(trustedProxiesOf('10.0.0.0/8,2000::/8')).toBeUndefined();
  });
});

describe('what is no address or range', () => {
  test.each([
    '',
    ' ',
    '10.0.0.0/8,',
    'proxy.internal',
    'localhost',
    '10.0.0.0/33',
    'fd00::/129',
    '10.0.0.0/08',
    '10.0.0.0/-8',
    '10.0.0.0/8/8',
    '10.0.0.0/',
    '10.0.0/8',
    '010.0.0.0/8',
    'fe80::1%eth0',
    '[fd00::1]',
    '10.0.0.1:8080',
    'http://10.0.0.1',
    '10.0.0.0/8 10.0.0.1',
  ])('"%s" is refused', (value) => {
    expect(trustedProxiesOf(value)).toBeUndefined();
  });

  test('more entries than any installation has are refused', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, index) => `10.0.0.${String(index)}`).join(',');
    expect(trustedProxiesOf(many(50))).toHaveLength(50);
    expect(trustedProxiesOf(many(51))).toBeUndefined();
  });
});
