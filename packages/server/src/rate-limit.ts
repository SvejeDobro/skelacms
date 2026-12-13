import { normalizeIP } from '@fastify/rate-limit';

// The rate limit of the delivery API (plan repository, ADR 0102, 0114).
// The window, the counting and the bounded store are the library's; what a
// client is counted by, and what it is told, are decided here.

/** The window of the limit: requests a minute. */
export const RATE_LIMIT_WINDOW_MS = 60_000;

/**
 * How many client keys are counted at once. The store is bounded so that
 * many addresses cannot exhaust memory; when it is full the key that was
 * used longest ago goes, and that client starts a new window.
 */
export const RATE_LIMIT_KEYS = 20_000;

/** An IPv6 client is counted by its /64: one customer holds a whole /64 (ADR 0102). */
const IPV6_PREFIX = 64;

/**
 * What a client is counted by, from the address the server takes it to
 * have: the address of the connection, or behind a named proxy the first
 * address of the forwarding header that is no named proxy (ADR 0102).
 *
 * An IPv4 address is counted as itself, also when it arrives written as
 * an IPv6 one (`::ffff:192.0.2.7`), so that one client is one key on a
 * socket of either family. An IPv6 address is counted by its /64.
 */
export function clientKeyOf(address: string): string {
  return normalizeIP(address, IPV6_PREFIX);
}
