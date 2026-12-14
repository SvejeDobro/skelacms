import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { build } from 'vite';
import { describe, expect, test } from 'vitest';

import { ADMIN_STYLE_HASHES } from '../index.ts';

import { injectedStyles, styleHash } from './testing/injected-styles.ts';

// The styles the component library writes into a page (plan repository,
// ADR 0130): the policy of the pages allows exactly these, by hash. When
// an upgrade of the library changes a text or adds a style, this fails,
// and the list in src/index.ts is changed in a reviewed pull request.

const admin = join(import.meta.dirname, '..', '..');
const fromAdmin = createRequire(join(admin, 'package.json'));
const components = fromAdmin.resolve('react-aria-components/package.json');
const fromComponents = createRequire(components);
/** The packages of the library that hold code: the components, and the two they are built on. */
const LIBRARY = [
  dirname(components),
  dirname(fromComponents.resolve('react-aria/package.json')),
  dirname(fromComponents.resolve('react-stately/package.json')),
];

describe('the styles React Aria writes into a page', () => {
  const styles = LIBRARY.flatMap((directory) => injectedStyles(directory));

  test('are two, and the policy names the hash of each and of nothing else', () => {
    expect(styles.map((style) => style.hash).sort()).toEqual([...ADMIN_STYLE_HASHES].sort());
    expect(styles).toHaveLength(2);
  });

  test('are the two we read: what can be pressed, and the page behind an overlay', () => {
    expect(styles.map((style) => style.text).sort()).toEqual([
      '@layer {\n  * {\n    overscroll-behavior: contain;\n  }\n}',
      '@layer {\n  [data-react-aria-pressable] {\n    touch-action: pan-x pan-y pinch-zoom;\n  }\n}',
    ]);
  });

  test('a hash is the SHA-256 of the exact text: one character more is another hash', () => {
    const [style] = styles;

    expect(styleHash(style?.text ?? '')).toBe(style?.hash);
    expect(ADMIN_STYLE_HASHES).not.toContain(styleHash(`${style?.text ?? ''} `));
    for (const hash of ADMIN_STYLE_HASHES) expect(hash).toMatch(/^sha256-[A-Za-z0-9+/]{43}=$/);
  });
});

describe('the bundle of the admin', () => {
  test('creates a style element in as many places as the policy has hashes, and no more', async () => {
    const result = await build({
      root: admin,
      configFile: join(admin, 'vite.config.ts'),
      logLevel: 'silent',
      build: { write: false },
    });
    const code = [result]
      .flat()
      .flatMap((one) => ('output' in one ? one.output : []))
      .map((file) => (file.type === 'chunk' ? file.code : ''))
      .join('\n');
    const places = code.match(/createElement\((['"`])style\1\)/g) ?? [];

    // Every library in the bundle counts here, not only React Aria: one
    // that starts to write styles is seen at the next build.
    expect(places.length).toBeLessThanOrEqual(ADMIN_STYLE_HASHES.length);
    expect(code).not.toMatch(/insertRule|adoptedStyleSheets|CSSStyleSheet\(/);
  }, 60_000);
});
