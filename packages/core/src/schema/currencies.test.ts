import { describe, expect, test } from 'vitest';

import { CURRENCY_DECIMALS, currencyDecimals, WITHDRAWN_CURRENCIES } from './currencies.ts';

// The table of currencies (plan repository, ADR 0169).
//
// **Every pair is written out here a second time, on purpose.** An amount
// is stored in the smallest unit of its currency, so a change of the
// decimals of a code changes what every stored amount is worth. This test
// fails on such a change. The way on is not to edit this list: it is an ADR
// with a migration of the stored amounts.
//
// Adding a code: add its pair to the table and to this list. Withdrawing a
// code: move it to the withdrawn codes of the table; its pair here stays.
const FROZEN = `
  AED=2 AFN=2 ALL=2 AMD=2 AOA=2 ARS=2 AUD=2
  AWG=2 AZN=2 BAM=2 BBD=2 BDT=2 BGN=2 BHD=3
  BIF=0 BMD=2 BND=2 BOB=2 BRL=2 BSD=2 BTN=2
  BWP=2 BYN=2 BZD=2 CAD=2 CDF=2 CHF=2 CLP=0
  CNY=2 COP=2 CRC=2 CUP=2 CVE=2 CZK=2 DJF=0
  DKK=2 DOP=2 DZD=2 EGP=2 ERN=2 ETB=2 EUR=2
  FJD=2 FKP=2 GBP=2 GEL=2 GHS=2 GIP=2 GMD=2
  GNF=0 GTQ=2 GYD=2 HKD=2 HNL=2 HRK=2 HTG=2
  HUF=2 IDR=2 ILS=2 INR=2 IQD=3 IRR=2 ISK=0
  JMD=2 JOD=3 JPY=0 KES=2 KGS=2 KHR=2 KMF=0
  KPW=2 KRW=0 KWD=3 KYD=2 KZT=2 LAK=2 LBP=2
  LKR=2 LRD=2 LSL=2 LYD=3 MAD=2 MDL=2 MGA=2
  MKD=2 MMK=2 MNT=2 MOP=2 MRU=2 MUR=2 MVR=2
  MWK=2 MXN=2 MYR=2 MZN=2 NAD=2 NGN=2 NIO=2
  NOK=2 NPR=2 NZD=2 OMR=3 PAB=2 PEN=2 PGK=2
  PHP=2 PKR=2 PLN=2 PYG=0 QAR=2 RON=2 RSD=2
  RUB=2 RWF=0 SAR=2 SBD=2 SCR=2 SDG=2 SEK=2
  SGD=2 SHP=2 SLE=2 SOS=2 SRD=2 SSP=2 STN=2
  SVC=2 SYP=2 SZL=2 THB=2 TJS=2 TMT=2 TND=3
  TOP=2 TRY=2 TTD=2 TWD=2 TZS=2 UAH=2 UGX=0
  USD=2 UYU=2 UZS=2 VED=2 VES=2 VND=0 VUV=0
  WST=2 XAF=0 XCD=2 XCG=2 XOF=0 XPF=0 YER=2
  ZAR=2 ZMW=2 ZWG=2
`;

const frozen = new Map(
  FROZEN.trim()
    .split(/\s+/)
    .map((pair) => {
      const [code = '', decimals = ''] = pair.split('=');
      return [code, Number(decimals)] as const;
    }),
);

describe('the table of currencies', () => {
  test('the decimals of every code are the frozen ones, and no code is gone', () => {
    expect(new Map(Object.entries(CURRENCY_DECIMALS))).toEqual(frozen);
  });

  test('157 codes: 155 of List One of 2026-09-17, and two that were withdrawn', () => {
    expect(frozen.size).toBe(157);
    expect([...WITHDRAWN_CURRENCIES].sort()).toEqual(['BGN', 'HRK']);
    for (const code of WITHDRAWN_CURRENCIES) expect(frozen.has(code)).toBe(true);
  });

  test('a code is three capital letters, and its decimals are none, two or three', () => {
    for (const [code, decimals] of frozen) {
      expect(code).toMatch(/^[A-Z]{3}$/);
      expect([0, 2, 3]).toContain(decimals);
    }
  });

  test.each([
    ['EUR', 2],
    ['JPY', 0],
    ['ISK', 0],
    ['BHD', 3],
    ['HUF', 2],
    ['TWD', 2],
    ['HRK', 2],
    ['BGN', 2],
  ])('%s has %i decimals', (code, decimals) => {
    expect(currencyDecimals(code)).toBe(decimals);
  });

  // A fund, a metal, a unit of account, the test code, "no currency", and
  // what only looks like a code.
  test.each([
    'USN',
    'CHE',
    'XAU',
    'XDR',
    'XTS',
    'XXX',
    'eur',
    'EURO',
    '',
    'constructor',
    '__proto__',
    'toString',
  ])('"%s" is no currency of the table', (code) => {
    expect(currencyDecimals(code)).toBeUndefined();
  });
});
