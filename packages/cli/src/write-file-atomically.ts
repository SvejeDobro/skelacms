import { renameSync, writeFileSync } from 'node:fs';

/**
 * Writes a file so that it is never seen half written: the text goes to a
 * temporary file in the same folder, which is then renamed over the target.
 * An interruption leaves either the old content or the new one.
 */
export function writeFileAtomically(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}
