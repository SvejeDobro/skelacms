/**
 * Why a call of the SDK failed without an outcome (plan repository, ADR 0134).
 *
 * - `network`: no response arrived.
 * - `notJson`: the response was no JSON.
 * - `unexpectedShape`: the response was JSON, and not what this version of the SDK knows.
 * - `tryAgain`: the server said that nothing was done and the request may be sent again.
 * - `server`: the server failed, or answered with a code that is no outcome of the call.
 */
export type SdkErrorReason = 'network' | 'notJson' | 'unexpectedShape' | 'tryAgain' | 'server';

export interface SdkErrorDetails {
  /** The status of the response, when there was one. */
  readonly status?: number;
  /** The code of the problem, when the response named one. */
  readonly code?: string;
  /** The id the server gave the request: what an operator finds in the log. */
  readonly requestId?: string;
  /** Seconds, from `Retry-After`. */
  readonly retryAfter?: number;
}

const MESSAGES: Readonly<Record<SdkErrorReason, string>> = {
  network: 'The server could not be reached.',
  notJson: 'The server answered with something that is no JSON.',
  unexpectedShape: 'The server answered with something this client does not know.',
  tryAgain: 'The server did not carry the request out. It may be sent again.',
  server: 'The server failed.',
};

/**
 * Everything of a call that is no outcome. It never holds the body of a
 * response, and its message never repeats anything a server sent.
 */
export class SdkError extends Error {
  override readonly name = 'SdkError';
  readonly reason: SdkErrorReason;
  readonly status: number | undefined;
  readonly code: string | undefined;
  readonly requestId: string | undefined;
  readonly retryAfter: number | undefined;

  constructor(reason: SdkErrorReason, details: SdkErrorDetails = {}) {
    super(MESSAGES[reason]);
    this.reason = reason;
    this.status = details.status;
    this.code = details.code;
    this.requestId = details.requestId;
    this.retryAfter = details.retryAfter;
  }
}
