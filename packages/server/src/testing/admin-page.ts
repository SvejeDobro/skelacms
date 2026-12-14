import { AxeBuilder } from '@axe-core/playwright';
import type { Browser, BrowserContext, BrowserContextOptions, Page } from 'playwright';

import { recordViolations, seeIos, violationsOf } from './in-page.ts';

/** A page of the admin in a browser, with everything it did wrong written down. */
export interface AdminPage {
  readonly page: Page;
  readonly context: BrowserContext;
  /** What the content security policy refused: the directive and what was blocked. */
  readonly violations: () => Promise<string[]>;
  /** Errors the page logged or threw. A refused request is one: a test that expects it removes it. */
  readonly errors: string[];
  /** How often a dialog of the browser itself appeared (`confirm`, `alert`, `beforeunload`). */
  readonly browserDialogs: () => number;
  /** The rules of WCAG 2.2 AA that axe finds broken on the page as it is now: `rule: target`. */
  readonly accessibilityProblems: () => Promise<string[]>;
  readonly close: () => Promise<void>;
}

/**
 * @param browser the browser of the test run
 * @param options the options of the context: a device, a locale
 * @param asIos whether the page is to see iOS (see `seeIos`)
 */
export async function openAdminPage(
  browser: Browser,
  options: BrowserContextOptions = {},
  asIos = false,
): Promise<AdminPage> {
  const context = await browser.newContext({ locale: 'en-US', ...options });
  const page = await context.newPage();
  const errors: string[] = [];
  let dialogs = 0;
  page.on('console', (message) => {
    // With the path of what failed: "a resource did not load" alone names nothing.
    if (message.type() === 'error') {
      const { url } = message.location();
      errors.push(url === '' ? message.text() : `${message.text()} (${new URL(url).pathname})`);
    }
  });
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('dialog', (dialog) => {
    dialogs += 1;
    void dialog.dismiss();
  });
  if (asIos) await seeIos(page);
  await recordViolations(page);

  return {
    page,
    context,
    errors,
    violations: () => violationsOf(page),
    browserDialogs: () => dialogs,
    accessibilityProblems: async () => {
      const { violations } = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
        .analyze();
      return violations.flatMap((violation) =>
        violation.nodes.map((node) => `${violation.id}: ${node.target.join(' ')}`),
      );
    },
    close: () => context.close(),
  };
}
