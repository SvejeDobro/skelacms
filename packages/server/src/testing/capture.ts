import type { LogDestination } from '../log.ts';

/** A destination that keeps what was logged, for tests. */
export interface CapturedLog extends LogDestination {
  /** Everything that was written, as it was written. */
  readonly text: () => string;
  /** The lines, each parsed: a line that is no JSON object fails the test that asks. */
  readonly lines: () => Record<string, unknown>[];
  readonly clear: () => void;
}

export function captureLog(): CapturedLog {
  let written = '';
  return {
    write(text) {
      written += text;
    },
    text: () => written,
    lines: () =>
      written
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
    clear: () => {
      written = '';
    },
  };
}
