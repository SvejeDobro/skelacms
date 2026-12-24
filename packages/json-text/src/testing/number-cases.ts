// The numbers the reviewer and the ADR name (plan repository, ADR 0175,
// 0178), for every place the rule is tested: the scan, a body over HTTP,
// a variable and a literal of GraphQL, and the admin.

/** Read back as they were written: accepted. */
export const KEPT_NUMBERS = [
  '0',
  '-0',
  '0.0',
  '0e400',
  '1',
  '-1',
  '5.0',
  '1e2',
  '1E+2',
  '100.0',
  '0.1',
  '0.10',
  '0.5',
  '2.50',
  '-12.50e3',
  '0.000001',
  '1e-7',
  '9007199254740991',
  '9007199254740992',
  '1e21',
  '123456789012345680000',
  '1.7976931348623157e308',
  '5e-324',
  '0.1e1',
] as const;

/** A double carries none of them: refused. */
export const CHANGED_NUMBERS = [
  '1e400',
  '-1e400',
  '9007199254740993',
  '1.0000000000000001',
  '0.30000000000000001',
  '12345678901234567',
  '123456789012345678',
  '1.7976931348623158e308',
  '4e-324',
  '1e-400',
  '0.1000000000000000055511151231257827',
] as const;
