/**
 * The address a link out of the admin may have (plan repository, ADR
 * 0140): absolute, and `http` or `https`. Anything else is no link, and
 * the caller shows the text without one.
 *
 * An address from content is input. `javascript:`, `data:` and whatever
 * else a browser would run or open in place are refused here, after the
 * browser's own parser has read the address: a scheme hidden behind a tab
 * or a line break is read as the browser would read it. Lint refuses an
 * `href` that is computed in any other way.
 */
export function safeHref(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
}
