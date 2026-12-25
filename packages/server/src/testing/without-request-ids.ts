// For the tests that look for a value a client sent in what the server
// answered or logged (plan repository, ADR 0124, 0167).

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A response or a log as it was written, with the ids of its requests cut
 * out.
 *
 * The id of a request is a random UUID that the server makes. It is no word
 * of the server about the request, and it may hold any few hexadecimal
 * digits in a row: `1e3` stands in one id of about 190. A test that sends
 * such a value and looks for it in the whole answer fails by chance, as one
 * did. Every test that looks for a sent value made of digits and the
 * letters a to f looks in what this returns.
 *
 * Nothing else is touched, byte for byte: the text is not parsed and
 * written again, which would turn `1e400` into `null` and hide the very
 * value a test looks for. Only a `requestId` that is a UUID is cut out, so
 * a value that a client got into that member would still be found. The id
 * is cut out wherever its text stands, so a value equal to the id of its
 * own request, which no client can know before it sends, is not found.
 *
 * @param text one JSON text (a body), or lines of JSON (a log); a line that is no JSON is kept as it is
 */
export function withoutRequestIds(text: string): string {
  const ids = new Set<string>();
  for (const line of text.split('\n')) {
    try {
      JSON.parse(line, (key, value: unknown) => {
        if (key === 'requestId' && typeof value === 'string' && UUID.test(value)) ids.add(value);
        return value;
      });
    } catch {
      // No JSON: no member to find an id in, and nothing is cut out of it.
    }
  }
  let said = text;
  for (const id of ids) said = said.replaceAll(id, '');
  return said;
}
