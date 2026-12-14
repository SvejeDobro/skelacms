import { ADMIN_STYLE_HASHES } from '@skelacms/admin';

// The HTTP baseline (plan repository, ADR 0101): what every response
// carries, who may read across origins, and the limits of a request.
// Closed by default: nothing here can be opened by a setting copied from a
// tutorial, because "*", a reflected origin and credentials across origins
// cannot be expressed.

/** The prefix of the admin API: the working state, always (ADR 0099). */
export const ADMIN_PREFIX = '/admin/api';
/** The prefix of the delivery API: the published state, always (ADR 0099). */
export const DELIVERY_PREFIX = '/api';

export type Api = 'admin' | 'delivery';

/** The limits of a request. Constants in the prototype. */
export const LIMITS = {
  /** A body of the admin API. */
  adminBodyBytes: 4 * 1024 * 1024,
  /** A body of the delivery API: a search. */
  deliveryBodyBytes: 64 * 1024,
  /** A parameter of a path, in characters. */
  pathParameter: 100,
  /** Receiving a whole request. */
  receiveMs: 30_000,
} as const;

/** Which API a URL is under, by its path. A path that is under neither belongs to none. */
export function apiOf(url: string): Api | undefined {
  const end = url.indexOf('?');
  const path = end === -1 ? url : url.slice(0, end);
  if (path === ADMIN_PREFIX || path.startsWith(`${ADMIN_PREFIX}/`)) return 'admin';
  if (path === DELIVERY_PREFIX || path.startsWith(`${DELIVERY_PREFIX}/`)) return 'delivery';
  return undefined;
}

/**
 * The headers of every response. A response is JSON: it is never a page,
 * never framed, and loads nothing. `Strict-Transport-Security` is the
 * reverse proxy's, where TLS ends.
 */
const EVERY_RESPONSE: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};

const NO_STORE: Readonly<Record<string, string>> = { 'Cache-Control': 'no-store' };

/**
 * The policy of the pages of the admin and of the files they load (plan
 * repository, ADR 0130): a page loads and runs only files of its own
 * origin. No `'unsafe-inline'`, no `'unsafe-eval'`, no nonce, no host.
 * The one thing that is not a file: the styles the component library writes
 * into a page by script, each allowed by the hash of its exact text
 * (`ADMIN_STYLE_HASHES` of the admin, held by a test there).
 * Trusted Types are enforced with no policy at all, so no code may turn a
 * string into HTML or into a script.
 *
 * Security-critical. A source is added here only by an ADR, with the test
 * that holds it.
 */
export const ADMIN_PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  `style-src 'self' ${ADMIN_STYLE_HASHES.map((hash) => `'${hash}'`).join(' ')}`,
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join('; ');

/**
 * The features of a browser that the pages of the admin switch off (plan
 * repository, ADR 0144): every one the admin does not use, which today is
 * every one. An empty allowlist holds for the page and for any frame in
 * it, so a script of the bundle that was tampered with cannot ask the
 * editor for the camera or read the clipboard in the name of the admin.
 *
 * Only names the browser of the tests knows: Chromium logs a warning for
 * any other, in every editor's console, and the browser test fails on it.
 *
 * Security-critical. A feature is switched on only by an ADR, for `self`,
 * with the screen that needs it; passkeys will be the first.
 */
export const ADMIN_FEATURES_OFF: readonly string[] = [
  'accelerometer',
  'autoplay',
  'camera',
  'clipboard-read',
  'clipboard-write',
  'display-capture',
  'encrypted-media',
  'fullscreen',
  'gamepad',
  'geolocation',
  'gyroscope',
  'hid',
  'identity-credentials-get',
  'idle-detection',
  'local-fonts',
  'magnetometer',
  'microphone',
  'midi',
  'otp-credentials',
  'payment',
  'picture-in-picture',
  'publickey-credentials-create',
  'publickey-credentials-get',
  'screen-wake-lock',
  'serial',
  'storage-access',
  'sync-xhr',
  'usb',
  'window-management',
  'xr-spatial-tracking',
];

/** The `Permissions-Policy` of the pages of the admin and of the files they load. */
export const ADMIN_PERMISSIONS_POLICY = ADMIN_FEATURES_OFF.map((feature) => `${feature}=()`).join(
  ', ',
);

const ADMIN_PAGE: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': ADMIN_PAGE_POLICY,
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  // With the opener policy, the page gets a process of its own, and nothing
  // of another origin is loaded into it that did not agree to be (ADR 0145).
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': ADMIN_PERMISSIONS_POLICY,
};

/**
 * The headers of a page of the admin, and of a file of its build (ADR
 * 0129, 0130). A page is never kept: it names the files of one build. A
 * file has a hash of its content in its name, so it never changes and may
 * be kept for good.
 */
export function adminPageHeaders(kind: 'page' | 'file'): Readonly<Record<string, string>> {
  return {
    ...ADMIN_PAGE,
    'Cache-Control': kind === 'page' ? 'no-store' : 'public, max-age=31536000, immutable',
  };
}

/**
 * The headers of a response to a request under an API, or under none.
 * Only the delivery API may be read by a page of another origin at all;
 * the admin API, which holds drafts, is never kept by a cache.
 */
export function headersFor(api: Api | undefined): Readonly<Record<string, string>> {
  return {
    ...EVERY_RESPONSE,
    'Cross-Origin-Resource-Policy': api === 'delivery' ? 'cross-origin' : 'same-origin',
    ...(api === 'admin' ? NO_STORE : {}),
    // A response of the delivery API differs by the origin that asked.
    ...(api === 'delivery' ? { Vary: 'Origin' } : {}),
  };
}

/** The headers of every problem: what `headersFor` gives, and no cache keeps an error. */
export function problemHeadersFor(api: Api | undefined): Readonly<Record<string, string>> {
  return { ...headersFor(api), ...NO_STORE };
}

/** What a preflight is told when its origin is listed. Credentials are never allowed across origins. */
export const PREFLIGHT_HEADERS: Readonly<Record<string, string>> = {
  'Access-Control-Allow-Methods': 'GET, POST',
  'Access-Control-Allow-Headers': 'Content-Type',
  // Remembered for ten minutes (ADR 0115): a search is a POST with a JSON
  // body, and without this nearly every one would cost two requests. Not
  // longer, so that an origin taken off the list stops being allowed soon.
  'Access-Control-Max-Age': '600',
};

/**
 * Whether an origin may read the delivery API from a browser: only when it
 * is on the list of the project, compared as a whole string. No pattern,
 * no lower-casing, no "null": `https://shop.example.evil.test` is not
 * `https://shop.example`.
 */
export function isAllowedOrigin(
  origin: string | string[] | undefined,
  allowed: ReadonlySet<string>,
): origin is string {
  return typeof origin === 'string' && allowed.has(origin);
}

/** The host of a `Host` header, its port left out: a name, or an IPv6 address in brackets. */
const HOST_HEADER = /^(\[[0-9a-f:.]+\]|[^:[\]\s/@]+)(?::\d{1,5})?$/;
const LOOPBACK_NAMES: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Whether the `Host` header of a request to the admin API names this
 * server (ADR 0095, 0111): a loopback name, or one of the hosts a
 * development server on the network was told it answers to. A page on any
 * site can send a request to an address, and a hostile name can be made to
 * resolve to it (DNS rebinding); the browser then sends that name here.
 * Read as text and compared whole, in lower case. The check is never off.
 */
export function isAllowedHostHeader(
  host: string | string[] | undefined,
  allowed: ReadonlySet<string>,
): boolean {
  if (typeof host !== 'string') return false;
  const name = HOST_HEADER.exec(host.toLowerCase())?.[1];
  return name !== undefined && (LOOPBACK_NAMES.has(name) || allowed.has(name));
}
