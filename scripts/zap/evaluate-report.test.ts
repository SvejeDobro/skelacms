import { describe, expect, test } from 'vitest';

import { type Alert, alertsOf, evaluate, exceptionsOf } from './evaluate-report.ts';

const alert = (pluginId: string, risk: number): Alert => ({
  pluginId,
  name: `Rule ${pluginId}`,
  risk,
  instances: ['GET http://127.0.0.1:3000/api/articles'],
});
const exception = (pluginId: string, expires: string, api: 'delivery' | 'admin' = 'delivery') => ({
  pluginId,
  api,
  reason: 'The header is set by the reverse proxy, where TLS ends.',
  expires,
});
const TODAY = '2026-12-14';

describe('what fails the job', () => {
  test('nothing, when there is no alert', () => {
    expect(evaluate('delivery', [], [], TODAY)).toEqual({ failures: [], notes: [] });
  });

  test.each([
    [0, false],
    [1, false],
    [2, true],
    [3, true],
  ])('an alert of risk %i: %s', (risk, fails) => {
    const { failures, notes } = evaluate('delivery', [alert('10001', risk)], [], TODAY);

    expect(failures.length > 0).toBe(fails);
    expect(notes.length > 0).toBe(!fails);
  });

  test('every failing alert is named, with its rule and where it was seen', () => {
    const { failures } = evaluate('delivery', [alert('10001', 2), alert('40018', 3)], [], TODAY);

    expect(failures).toEqual([
      '10001 Rule 10001 (medium): GET http://127.0.0.1:3000/api/articles',
      '40018 Rule 40018 (high): GET http://127.0.0.1:3000/api/articles',
    ]);
  });
});

describe('an exception', () => {
  test('accepts the alert of its rule until its last day, and says why', () => {
    for (const expires of ['2026-12-14', '2027-01-01']) {
      const { failures, notes } = evaluate(
        'delivery',
        [alert('10001', 2)],
        [exception('10001', expires)],
        TODAY,
      );

      expect(failures).toEqual([]);
      expect(notes[0]).toContain(`Accepted until ${expires}: The header is set`);
    }
  });

  test('that has ended accepts nothing', () => {
    const { failures } = evaluate(
      'delivery',
      [alert('10001', 2)],
      [exception('10001', '2026-12-13')],
      TODAY,
    );

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('Its exception ended on 2026-12-13');
  });

  test('holds for its rule and its API only', () => {
    const exceptions = [
      exception('10002', '2027-01-01'),
      exception('10001', '2027-01-01', 'admin'),
    ];

    expect(evaluate('delivery', [alert('10001', 3)], exceptions, TODAY).failures).toHaveLength(1);
    expect(evaluate('admin', [alert('10001', 3)], exceptions, TODAY).failures).toEqual([]);
  });

  test('that matches no alert is noted, so that it is removed', () => {
    const { failures, notes } = evaluate('delivery', [], [exception('10001', '2027-01-01')], TODAY);

    expect(failures).toEqual([]);
    expect(notes).toEqual([
      'The exception for 10001 matched no alert of the delivery API. Remove it.',
    ]);
  });
});

describe('the file of exceptions', () => {
  test('is read when every entry names a rule, an API, a reason and a date', () => {
    expect(exceptionsOf([])).toEqual([]);
    expect(exceptionsOf([exception('10001', '2027-01-01')])).toEqual([
      exception('10001', '2027-01-01'),
    ]);
  });

  test.each([
    ['no list', {}],
    ['an entry that is no object', ['10001']],
    ['no rule', [{ ...exception('10001', '2027-01-01'), pluginId: 10001 }]],
    ['a rule by name', [{ ...exception('10001', '2027-01-01'), pluginId: 'CSP' }]],
    ['another API', [{ ...exception('10001', '2027-01-01'), api: 'all' }]],
    ['no reason', [{ ...exception('10001', '2027-01-01'), reason: '' }]],
    ['a reason of a word', [{ ...exception('10001', '2027-01-01'), reason: 'false positive' }]],
    ['no date', [{ pluginId: '10001', api: 'delivery', reason: exception('1', '').reason }]],
    ['a date that is none', [exception('10001', '2027-13-45')]],
    ['a date in another form', [exception('10001', '01.03.2027')]],
    ['"never"', [exception('10001', 'never')]],
    ['one more member', [{ ...exception('10001', '2027-01-01'), instances: '*' }]],
  ])('is refused with %s', (_what, value) => {
    expect(exceptionsOf(value)).toBeTypeOf('string');
  });
});

describe('the report', () => {
  const report = {
    site: [
      {
        '@name': 'http://127.0.0.1:3000',
        alerts: [
          {
            pluginid: '10021',
            alert: 'X-Content-Type-Options Header Missing',
            riskcode: '1',
            instances: [{ uri: 'http://127.0.0.1:3000/api/articles', method: 'GET' }],
          },
        ],
      },
      { '@name': 'http://127.0.0.1:3001', alerts: [] },
    ],
  };

  test('gives its alerts, with the risk as a number', () => {
    expect(alertsOf(report)).toEqual([
      {
        pluginId: '10021',
        name: 'X-Content-Type-Options Header Missing',
        risk: 1,
        instances: ['GET http://127.0.0.1:3000/api/articles'],
      },
    ]);
  });

  test.each([
    ['nothing', undefined],
    ['an empty object', {}],
    ['a site without alerts', { site: [{}] }],
    ['an alert without a rule', { site: [{ alerts: [{ riskcode: '3' }] }] }],
    ['an alert without a risk', { site: [{ alerts: [{ pluginid: '1' }] }] }],
    ['a risk that is none', { site: [{ alerts: [{ pluginid: '1', riskcode: 'High' }] }] }],
  ])('is not read as "no alerts" when it is %s', (_what, value) => {
    expect(alertsOf(value)).toBeTypeOf('string');
  });
});
