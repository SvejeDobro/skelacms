import { BlockList, isIP } from 'node:net';

/**
 * The entries of `SKELACMS_TRUSTED_PROXIES` (plan repository, ADR 0102,
 * 0113): the proxies whose forwarding header the server reads.
 *
 * Security-critical. Whoever connects from a trusted range writes the
 * address the rate limit counts, so a range that is too wide is no limit.
 * "Trust every proxy" cannot be written, in one entry or in two halves:
 * every range has a shortest prefix.
 */

/** More entries than the proxies of any installation. */
export const MAX_TRUSTED_PROXIES = 50;

/** The shortest prefix of a range, by what it is a range of. */
export const SHORTEST_PREFIX = {
  ipv4: 8,
  /** Inside the unique local addresses, `fc00::/7`: the whole of an internal network. */
  ipv6UniqueLocal: 7,
  /** Any other IPv6: where the public ranges of the CDNs in front of a server begin. */
  ipv6: 32,
} as const;

const UNIQUE_LOCAL = new BlockList();
UNIQUE_LOCAL.addSubnet('fc00::', 7, 'ipv6');
/**
 * The IPv6 ranges whose last 32 bits are an IPv4 address (ADR 0113): the
 * mapped addresses a socket of both families reports an IPv4 client by,
 * the old IPv4-compatible form, and the well-known prefix of NAT64. An
 * IPv6 range that lies in one of them, or holds one, is a range of IPv4
 * addresses and is judged as one: `::/64` holds every IPv4 address there is.
 */
const IPV4_IN_IPV6: readonly string[] = ['::ffff:0.0.0.0', '::', '64:ff9b::'];
const EMBEDDED_BITS = 96;
const EMBEDDED = IPV4_IN_IPV6.map((start) => {
  const block = new BlockList();
  block.addSubnet(start, EMBEDDED_BITS, 'ipv6');
  return block;
});

/** Whether an IPv6 range lies in the IPv4 addresses written as IPv6, or holds a range of them. */
function isRangeOfIpv4(address: string, length: number): boolean {
  if (length >= EMBEDDED_BITS) return EMBEDDED.some((block) => block.check(address, 'ipv6'));
  const range = new BlockList();
  range.addSubnet(address, length, 'ipv6');
  return IPV4_IN_IPV6.some((start) => range.check(start, 'ipv6'));
}

const PREFIX_LENGTH = /^(?:0|[1-9]\d{0,2})$/;

/** One entry as it is handed on, or `undefined` when it is no address or range, or a range wider than allowed. */
function entryOf(text: string): string | undefined {
  const slash = text.indexOf('/');
  const address = slash === -1 ? text : text.slice(0, slash);
  // No zone: an address with one names an interface of this machine.
  const family = address.includes('%') ? 0 : isIP(address);
  if (family === 0) return undefined;
  const bits = family === 4 ? 32 : 128;
  if (slash === -1) return `${address.toLowerCase()}/${String(bits)}`;

  const written = text.slice(slash + 1);
  if (!PREFIX_LENGTH.test(written)) return undefined;
  const length = Number(written);
  if (length > bits) return undefined;

  let shortest: number;
  if (family === 4) {
    shortest = SHORTEST_PREFIX.ipv4;
  } else if (isRangeOfIpv4(address, length)) {
    // Judged as the IPv4 range it is.
    shortest = EMBEDDED_BITS + SHORTEST_PREFIX.ipv4;
  } else if (UNIQUE_LOCAL.check(address, 'ipv6')) {
    shortest = SHORTEST_PREFIX.ipv6UniqueLocal;
  } else {
    shortest = SHORTEST_PREFIX.ipv6;
  }
  return length < shortest ? undefined : `${address.toLowerCase()}/${String(length)}`;
}

/**
 * Reads the value of the variable.
 *
 * @returns the entries, each as `address/length`, or `undefined` when any entry is not accepted: no address, a zone, a range wider than the rule allows, an empty entry, or too many
 */
export function trustedProxiesOf(value: string): readonly string[] | undefined {
  const texts = value.split(',').map((entry) => entry.trim());
  if (texts.length > MAX_TRUSTED_PROXIES) return undefined;
  const entries: string[] = [];
  for (const text of texts) {
    const entry = entryOf(text);
    if (entry === undefined) return undefined;
    if (!entries.includes(entry)) entries.push(entry);
  }
  return entries;
}
