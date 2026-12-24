/**
 * The currencies an amount of money may be in, each with the number of its
 * decimals (plan repository, ADR 0149, 0169).
 *
 * **The decimals of a code never change.** An amount is stored in the
 * smallest unit of its currency, so the number of decimals is part of what
 * every stored amount means: with another number here, every amount in a
 * database would be worth a power of ten more or less, and nothing would
 * have been written. A code may be added, and a code that ISO withdraws
 * moves to the second list and stays. A change of the decimals of a code
 * fails `currencies.test.ts`, and needs an ADR with a migration of the
 * stored amounts.
 *
 * Source: ISO 4217, List One, as SIX publishes it (`list-one.xml`), in
 * the list published on 2026-09-17. Left out: a code the list marks as a
 * fund, and a code without decimals of its own (metals, units of account,
 * the test code and `XXX`). Where a payment processor counts a currency
 * differently from ISO 4217, that is the work of the integration with that
 * processor: this table follows ISO.
 *
 * Never from `Intl`: its data follows the version of the runtime.
 */
const ACTIVE = {
  // No decimals.
  BIF: 0,
  CLP: 0,
  DJF: 0,
  GNF: 0,
  ISK: 0,
  JPY: 0,
  KMF: 0,
  KRW: 0,
  PYG: 0,
  RWF: 0,
  UGX: 0,
  VND: 0,
  VUV: 0,
  XAF: 0,
  XOF: 0,
  XPF: 0,
  // Two decimals.
  AED: 2,
  AFN: 2,
  ALL: 2,
  AMD: 2,
  AOA: 2,
  ARS: 2,
  AUD: 2,
  AWG: 2,
  AZN: 2,
  BAM: 2,
  BBD: 2,
  BDT: 2,
  BMD: 2,
  BND: 2,
  BOB: 2,
  BRL: 2,
  BSD: 2,
  BTN: 2,
  BWP: 2,
  BYN: 2,
  BZD: 2,
  CAD: 2,
  CDF: 2,
  CHF: 2,
  CNY: 2,
  COP: 2,
  CRC: 2,
  CUP: 2,
  CVE: 2,
  CZK: 2,
  DKK: 2,
  DOP: 2,
  DZD: 2,
  EGP: 2,
  ERN: 2,
  ETB: 2,
  EUR: 2,
  FJD: 2,
  FKP: 2,
  GBP: 2,
  GEL: 2,
  GHS: 2,
  GIP: 2,
  GMD: 2,
  GTQ: 2,
  GYD: 2,
  HKD: 2,
  HNL: 2,
  HTG: 2,
  HUF: 2,
  IDR: 2,
  ILS: 2,
  INR: 2,
  IRR: 2,
  JMD: 2,
  KES: 2,
  KGS: 2,
  KHR: 2,
  KPW: 2,
  KYD: 2,
  KZT: 2,
  LAK: 2,
  LBP: 2,
  LKR: 2,
  LRD: 2,
  LSL: 2,
  MAD: 2,
  MDL: 2,
  MGA: 2,
  MKD: 2,
  MMK: 2,
  MNT: 2,
  MOP: 2,
  MRU: 2,
  MUR: 2,
  MVR: 2,
  MWK: 2,
  MXN: 2,
  MYR: 2,
  MZN: 2,
  NAD: 2,
  NGN: 2,
  NIO: 2,
  NOK: 2,
  NPR: 2,
  NZD: 2,
  PAB: 2,
  PEN: 2,
  PGK: 2,
  PHP: 2,
  PKR: 2,
  PLN: 2,
  QAR: 2,
  RON: 2,
  RSD: 2,
  RUB: 2,
  SAR: 2,
  SBD: 2,
  SCR: 2,
  SDG: 2,
  SEK: 2,
  SGD: 2,
  SHP: 2,
  SLE: 2,
  SOS: 2,
  SRD: 2,
  SSP: 2,
  STN: 2,
  SVC: 2,
  SYP: 2,
  SZL: 2,
  THB: 2,
  TJS: 2,
  TMT: 2,
  TOP: 2,
  TRY: 2,
  TTD: 2,
  TWD: 2,
  TZS: 2,
  UAH: 2,
  USD: 2,
  UYU: 2,
  UZS: 2,
  VED: 2,
  VES: 2,
  WST: 2,
  XCD: 2,
  XCG: 2,
  YER: 2,
  ZAR: 2,
  ZMW: 2,
  ZWG: 2,
  // Three decimals.
  BHD: 3,
  IQD: 3,
  JOD: 3,
  KWD: 3,
  LYD: 3,
  OMR: 3,
  TND: 3,
} as const;

/**
 * Codes ISO 4217 withdrew, with the decimals they had. Only codes that
 * were chosen are here, each added by a pull request: this is not the
 * whole of List Three. The decimals are those of the amendment that
 * withdrew the code, named beside it; List Three (`list-three.xml`, as
 * published on 2026-01-01) confirms the code and the date and holds no
 * decimals. They are frozen like those of every other code.
 */
const WITHDRAWN = {
  // Bulgaria, Bulgarian Lev, 975: ISO 4217 Amendment 180, withdrawn 2026-01.
  BGN: 2,
  // Croatia, Kuna, 191: ISO 4217 Amendment 174, withdrawn 2023-01.
  HRK: 2,
} as const;

/** A code of the table: one a definition may list. */
export type CurrencyCode = keyof typeof ACTIVE | keyof typeof WITHDRAWN;

/** Every code with its decimals, the withdrawn ones too. */
export const CURRENCY_DECIMALS: Readonly<Record<CurrencyCode, 0 | 2 | 3>> = {
  ...ACTIVE,
  ...WITHDRAWN,
};

/** The codes ISO 4217 withdrew: usable, and never offered by default. */
export const WITHDRAWN_CURRENCIES: readonly CurrencyCode[] = Object.keys(
  WITHDRAWN,
) as (keyof typeof WITHDRAWN)[];

/** The decimals of a currency, or undefined for a code the table does not have. */
export function currencyDecimals(code: string): 0 | 2 | 3 | undefined {
  // An own key: "constructor" and "toString" are no currencies.
  return Object.hasOwn(CURRENCY_DECIMALS, code)
    ? CURRENCY_DECIMALS[code as CurrencyCode]
    : undefined;
}
