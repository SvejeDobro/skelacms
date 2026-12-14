// Decides what a report of OWASP ZAP means for the job: an alert of medium
// risk or higher fails it, unless .github/zap/exceptions.json accepts it,
// with a reason and until a date. The rules are in scripts/zap/evaluate-report.ts.
//
//   node scripts/check-zap-report.ts <delivery|admin> <report.json> <exceptions.json>

import { readFileSync } from 'node:fs';

import { alertsOf, evaluate, exceptionsOf } from './zap/evaluate-report.ts';

const [api, reportFile, exceptionsFile] = process.argv.slice(2);
if (
  (api !== 'delivery' && api !== 'admin') ||
  reportFile === undefined ||
  exceptionsFile === undefined
) {
  console.error(
    'Usage: node scripts/check-zap-report.ts <delivery|admin> <report.json> <exceptions.json>',
  );
  process.exit(2);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const json = (file: string): unknown => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as unknown;
  } catch {
    return fail(`${file} cannot be read as JSON.`);
  }
};

const exceptions = exceptionsOf(json(exceptionsFile));
if (typeof exceptions === 'string') fail(`${exceptionsFile}: ${exceptions}`);
const alerts = alertsOf(json(reportFile));
if (typeof alerts === 'string') fail(`${reportFile}: ${alerts}`);

const today = new Date().toISOString().slice(0, 10);
const { failures, notes } = evaluate(api, alerts, exceptions, today);

console.log(`The scan of the ${api} API: ${String(alerts.length)} kinds of alert.`);
for (const note of notes) console.log(`  note: ${note}`);
if (failures.length > 0) {
  for (const failure of failures) console.error(`  FAILS: ${failure}`);
  fail(
    `${String(failures.length)} of medium risk or higher. Fix the cause, or accept it in ${exceptionsFile} with a reason and a date.`,
  );
}
console.log('  Nothing of medium risk or higher.');
