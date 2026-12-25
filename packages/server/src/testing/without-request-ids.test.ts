import { describe, expect, test } from 'vitest';

import { withoutRequestIds } from './without-request-ids.ts';

// The helper stands between a test and what the server said, so what it
// cuts out is held here: the random id of a request, and nothing else.

/** An id that holds "1e3", as the one that failed a test did. */
const ID = '1069db95-aefe-4df5-ac2a-1fa411e39118';
const OTHER = '7b0c1e3a-0000-4000-8000-00000000abcd';

describe('what is cut out', () => {
  test('the id of a REST problem, at the top of the body', () => {
    const body = `{"code":"VALIDATION_FAILED","status":400,"requestId":"${ID}"}`;

    expect(withoutRequestIds(body)).toBe(
      '{"code":"VALIDATION_FAILED","status":400,"requestId":""}',
    );
    expect(withoutRequestIds(body)).not.toContain('1e3');
  });

  test('the id in the extensions of every error of a GraphQL answer', () => {
    const body = JSON.stringify({
      errors: [
        { message: 'a', extensions: { code: 'X', requestId: ID } },
        { message: 'b', extensions: { code: 'X', requestId: ID } },
      ],
    });

    expect(withoutRequestIds(body)).not.toContain(ID);
    expect(withoutRequestIds(body)).toContain('"message":"b"');
  });

  test('the id of every line of a log, each line with its own', () => {
    const log = [
      `{"level":"info","requestId":"${ID}","route":"/api/articles","status":400}`,
      `{"level":"info","requestId":"${OTHER}","route":"/api/articles","status":200}`,
      '',
    ].join('\n');

    const said = withoutRequestIds(log);
    expect(said).not.toContain(ID);
    expect(said).not.toContain(OTHER);
    expect(said.split('\n')).toHaveLength(3);
    expect(said).toContain('"status":400');
  });
});

describe('what is kept', () => {
  test('every other byte, as it was written: a number is not read and written again', () => {
    // Parsed and written again, these would be null, 9007199254740992 and 1.
    const body = `{"a":[1e400,9007199254740993,1.0000000000000001],"requestId":"${ID}"}`;

    expect(withoutRequestIds(body)).toBe(
      '{"a":[1e400,9007199254740993,1.0000000000000001],"requestId":""}',
    );
  });

  test('a sent value anywhere but in the id, also when it is the text of an id', () => {
    const body = `{"title":"The value 1e3 is no decimal.","detail":"${OTHER}","requestId":"${ID}"}`;

    const said = withoutRequestIds(body);
    expect(said).toContain('1e3');
    expect(said).toContain(OTHER);
  });

  test('a requestId that is no UUID: a value a client got into it would be found', () => {
    for (const value of ['1e3', 'chosen-by-the-client', `${ID} 1e3`, ID.toUpperCase()]) {
      const body = JSON.stringify({ requestId: value });
      expect(withoutRequestIds(body)).toBe(body);
    }
    expect(withoutRequestIds('{"requestId":1000}')).toBe('{"requestId":1000}');
  });

  test('a member of another name that holds an id', () => {
    const body = `{"id":"${ID}","request":"${ID}"}`;
    expect(withoutRequestIds(body)).toBe(body);
  });

  test('a text that is no JSON, whole', () => {
    for (const text of ['', 'not json 1e3', `<html>${ID}</html>`, `{"requestId":"${ID}"`]) {
      expect(withoutRequestIds(text)).toBe(text);
    }
  });
});
