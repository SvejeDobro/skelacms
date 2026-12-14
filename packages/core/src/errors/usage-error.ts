/**
 * A program of ours was started in a way it cannot be: a command that does
 * not exist, an option that does not fit, a variable that is missing. The
 * message is for the person who typed it and is all there is to say: no
 * stack, which would tell nothing, and no code, since nothing went wrong
 * in the program.
 */
export class UsageError extends Error {
  override readonly name = 'UsageError';

  constructor(message: string) {
    super(message);
    delete this.stack;
  }
}
