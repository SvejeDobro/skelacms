import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The styles a library writes into the page by script (plan repository,
// ADR 0130), found in its source. For Node. A helper of the test that holds the hashes of the policy to the installed library.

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

/** The text of a constant of a file that is written as `const name = '…';`, found without building a pattern from the name. */
function constantOf(source: string, name: string): string | undefined {
  for (const keyword of ['const', 'let', 'var']) {
    const declared = `${keyword} ${name} = '`;
    const start = source.indexOf(declared);
    if (start === -1) continue;
    const from = start + declared.length;
    const end = source.indexOf("';", from);
    const value = end === -1 ? undefined : source.slice(from, end);
    if (value !== undefined && !value.includes("'") && !value.includes('\n')) return value;
  }
  return undefined;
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
        const value = constantOf(source, name);
        if (value === undefined) {
          throw new Error(`${file} writes a style with a part that is no constant: ${name}.`);
        }
        return value;
      });
      const text = trimmed === undefined ? filled : filled.trim();
      found.push({ file, text, hash: styleHash(text) });
    }
  }
  return found;
}
