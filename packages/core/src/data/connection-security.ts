/**
 * How far a connection to the database is protected (plan repository,
 * ADR 0104, 0107).
 *
 * - `none`: not encrypted.
 * - `unverified`: encrypted, the certificate not verified.
 * - `authority`: encrypted, the authority of the certificate verified, its name not.
 * - `verified`: encrypted, the authority and the name verified.
 */
export type TlsLevel = 'none' | 'unverified' | 'authority' | 'verified';

/** The values of `sslmode`, each with the level it gives where TLS is not required (ADR 0107). */
const LEVEL_WHERE_NOT_REQUIRED: ReadonlyMap<string, TlsLevel> = new Map([
  // There is no "TLS if the server has it": the string says which it is.
  ['disable', 'none'],
  ['allow', 'none'],
  ['prefer', 'none'],
  ['require', 'unverified'],
  ['verify-ca', 'authority'],
  ['verify-full', 'verified'],
]);

/** The values of `sslmode` there are. Safe to print: a value outside the list is never shown. */
export const SSL_MODES: readonly string[] = [...LEVEL_WHERE_NOT_REQUIRED.keys()];

const LOOPBACK_V4 = /^127\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/**
 * Whether a host is this machine, read from its text as the URL parser
 * gives it (plan repository, ADR 0107). Nothing is looked up: a name that
 * resolves to a loopback address is not local.
 *
 * Local is `localhost` in any case of letters, an IPv4 address written
 * as four decimal numbers that starts with 127, and `[::1]`. Nothing else
 * is: not `localhost.`, not `0.0.0.0`, not `127.1`, not an IPv4 address
 * written as IPv6. A wrong "not local" costs a message; a wrong "local"
 * costs the encryption, so the list is short and closed.
 *
 * @param hostname the `hostname` of a URL: an IPv6 address is in brackets and in its shortest form
 */
export function isLocalHost(hostname: string): boolean {
  if (hostname.toLowerCase() === 'localhost') return true;
  if (hostname === '[::1]') return true;
  const parts = LOOPBACK_V4.exec(hostname);
  return parts?.slice(1).every((part) => Number(part) <= 255) ?? false;
}

export type TlsDecision =
  | { readonly level: TlsLevel }
  /** `required`: a host that is not local, and less than verified TLS. `unknown`: no such sslmode. `socket`: TLS asked of a Unix socket. */
  | { readonly refused: 'required' | 'unknown' | 'socket' };

/**
 * What `sslmode` gives for a host (ADR 0104, 0107).
 *
 * A host that is not local gets verified TLS, also without any
 * `sslmode`, and every weaker mode is refused; `verify-ca` is weaker,
 * because it does not check the name. Where TLS is not required, which is
 * a local host or the operator's explicit setting, each mode is what it
 * says.
 */
export function decideTls(input: {
  readonly local: boolean;
  readonly socket: boolean;
  readonly sslmode: string | undefined;
  /** `SKELACMS_UNSAFE_DATABASE_WITHOUT_TLS=true`. */
  readonly withoutTls: boolean;
}): TlsDecision {
  const { sslmode } = input;
  const level = sslmode === undefined ? undefined : LEVEL_WHERE_NOT_REQUIRED.get(sslmode);
  if (sslmode !== undefined && level === undefined) return { refused: 'unknown' };

  if (input.socket) {
    return level === undefined || sslmode === 'disable' ? { level: 'none' } : { refused: 'socket' };
  }
  if (input.local || input.withoutTls) return { level: level ?? 'none' };
  return level === undefined || level === 'verified'
    ? { level: 'verified' }
    : { refused: 'required' };
}
