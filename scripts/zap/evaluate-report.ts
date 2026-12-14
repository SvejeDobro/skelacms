// What a report of OWASP ZAP means for the job (CONTRIBUTING.md, "The scan
// of the running server"). Pure: the script that reads the files is
// scripts/check-zap-report.ts.
//
// An alert of medium risk or higher fails the job. An exception names the
// rule of ZAP and the API, says why, and ends on a date: after it the alert
// fails again, so nothing is excepted for good without being looked at.

/** The risk of an alert as ZAP numbers it: 0 informational, 1 low, 2 medium, 3 high. */
export const FAILING_RISK = 2;

export interface Exception {
  /** The id of the rule of ZAP, as in the report: "10038". */
  readonly pluginId: string;
  /** Which scan it holds for. */
  readonly api: 'delivery' | 'admin';
  readonly reason: string;
  /** The last day it holds, `YYYY-MM-DD`. */
  readonly expires: string;
}

export interface Alert {
  readonly pluginId: string;
  readonly name: string;
  readonly risk: number;
  /** Where it was seen: method and URL, at most a few. */
  readonly instances: readonly string[];
}

export interface Verdict {
  /** Why the job fails. Empty when it passes. */
  readonly failures: readonly string[];
  /** What is worth a line in the log and does not fail the job. */
  readonly notes: readonly string[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * The exceptions of a file, or what is wrong with it. A file that cannot be
 * read as exceptions is a failure, never "no exceptions".
 */
export function exceptionsOf(value: unknown): Exception[] | string {
  if (!Array.isArray(value)) return 'The file of exceptions is a JSON list.';
  const exceptions: Exception[] = [];
  for (const [index, entry] of value.entries()) {
    const at = `Exception ${String(index + 1)}`;
    if (!isRecord(entry)) return `${at} is not an object.`;
    const { pluginId, api, reason, expires, ...rest } = entry;
    if (Object.keys(rest).length > 0) return `${at} has a member that is not known.`;
    if (typeof pluginId !== 'string' || !/^\d+$/.test(pluginId)) {
      return `${at} names no rule: "pluginId" is the id of the rule, as a string of digits.`;
    }
    if (api !== 'delivery' && api !== 'admin') return `${at}: "api" is "delivery" or "admin".`;
    if (typeof reason !== 'string' || reason.trim().length < 20) {
      return `${at} gives no reason: "reason" says why the alert is accepted, in a sentence.`;
    }
    if (typeof expires !== 'string' || !DAY.test(expires) || Number.isNaN(Date.parse(expires))) {
      return `${at}: "expires" is a date, YYYY-MM-DD.`;
    }
    exceptions.push({ pluginId, api, reason, expires });
  }
  return exceptions;
}

/**
 * The alerts of a report in the JSON that ZAP writes, or what is wrong with
 * it. A report that cannot be read is a failure, never "no alerts".
 */
export function alertsOf(report: unknown): Alert[] | string {
  if (!isRecord(report) || !Array.isArray(report['site'])) {
    return 'The report has no list of sites: it is not a report of ZAP.';
  }
  const alerts: Alert[] = [];
  for (const site of report['site'] as unknown[]) {
    if (!isRecord(site) || !Array.isArray(site['alerts'])) {
      return 'A site of the report has no list of alerts.';
    }
    for (const alert of site['alerts'] as unknown[]) {
      if (!isRecord(alert)) return 'An alert of the report is not an object.';
      const risk = Number(alert['riskcode']);
      const pluginId = alert['pluginid'];
      if (typeof pluginId !== 'string' || !Number.isInteger(risk) || risk < 0 || risk > 3) {
        return 'An alert of the report has no rule or no risk.';
      }
      const instances = Array.isArray(alert['instances']) ? (alert['instances'] as unknown[]) : [];
      alerts.push({
        pluginId,
        name: typeof alert['alert'] === 'string' ? alert['alert'] : pluginId,
        risk,
        instances: instances
          .filter(isRecord)
          .slice(0, 5)
          .map((instance) => `${String(instance['method'])} ${String(instance['uri'])}`),
      });
    }
  }
  return alerts;
}

const RISK = ['informational', 'low', 'medium', 'high'];

/**
 * @param today `YYYY-MM-DD`; an exception holds on its last day
 */
export function evaluate(
  api: 'delivery' | 'admin',
  alerts: readonly Alert[],
  exceptions: readonly Exception[],
  today: string,
): Verdict {
  const failures: string[] = [];
  const notes: string[] = [];
  const mine = exceptions.filter((exception) => exception.api === api);

  for (const alert of alerts) {
    const line = `${alert.pluginId} ${alert.name} (${RISK[alert.risk] ?? '?'}): ${alert.instances.join(', ')}`;
    if (alert.risk < FAILING_RISK) {
      notes.push(line);
      continue;
    }
    const exception = mine.find((candidate) => candidate.pluginId === alert.pluginId);
    if (exception === undefined) {
      failures.push(line);
    } else if (exception.expires < today) {
      failures.push(`${line}. Its exception ended on ${exception.expires}: ${exception.reason}`);
    } else {
      notes.push(`${line}. Accepted until ${exception.expires}: ${exception.reason}`);
    }
  }
  for (const exception of mine) {
    if (!alerts.some((alert) => alert.pluginId === exception.pluginId)) {
      notes.push(
        `The exception for ${exception.pluginId} matched no alert of the ${api} API. Remove it.`,
      );
    }
  }
  return { failures, notes };
}
