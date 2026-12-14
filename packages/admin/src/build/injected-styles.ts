import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The styles a library writes into the page by script (plan repository,
// ADR 0130), found in its source. For Node: tests and the build use it.

export interface InjectedStyle {
  /** The file that creates the `style` element. */
  readonly file: string;
  /** The exact text it gives the element. */
  readonly text: string;
  /** What the policy of a page names to allow it. */
  readonly hash: string;
}

const CREATES_A_STYLE = /createElement\((['"`])style\1\)/;
const TEXT = /\.textContent = `([^`]*)`(\.trim\(\))?/g;

/** What a policy names for a style with this text. */
export function styleHash(text: string): string {
  return `sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}`;
}

function filesUnder(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : filesUnder(path);
    return entry.name.endsWith('.mjs') ? [path] : [];
  });
}

/**
 * Every style the modules of a package write into a page.
 *
 * A file that creates a `style` element must give it a text this
 * function can read whole: a template whose only holes are constants of
 * the same file. Anything else throws, so a new way of writing a style is
 * never passed over.
 *
 * @throws Error when a file creates a style and its text cannot be read
 */
export function injectedStyles(packageDirectory: string): InjectedStyle[] {
  const found: InjectedStyle[] = [];
  for (const file of filesUnder(packageDirectory)) {
    const source = readFileSync(file, 'utf8');
    if (!CREATES_A_STYLE.test(source)) continue;
    const texts = [...source.matchAll(TEXT)];
    const created = source.split(CREATES_A_STYLE).length;
    if (texts.length === 0 || texts.length !== (created - 1) / 2) {
      throw new Error(`${file} creates a style element whose text cannot be read.`);
    }
    for (const [, template = '', trimmed] of texts) {
      const filled = template.replace(/\$\{([^}]*)\}/g, (_hole, name: string) => {
        const constant = new RegExp(
          `(?:const|let|var) ${name.replace(/[$]/g, '\\$&')} = '([^']*)';`,
        ).exec(source);
        if (constant?.[1] === undefined) {
          throw new Error(`${file} writes a style with a part that is no constant: ${name}.`);
        }
        return constant[1];
      });
      const text = trimmed === undefined ? filled : filled.trim();
      found.push({ file, text, hash: styleHash(text) });
    }
  }
  return found;
}
