/** What the command line tool needs from the outside, so that tests can stand in for it. */
export interface CliIo {
  /** The folder the command runs in. */
  readonly cwd: string;
  /** The environment variables. Connection strings come from here, never from the command line. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Prints one line of normal output. */
  readonly out: (text: string) => void;
  /** Prints one line of error output. */
  readonly err: (text: string) => void;
}
