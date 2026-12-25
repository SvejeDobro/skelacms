import type { Locator, Page } from 'playwright';

// What the browser tests ask of a page, run inside it. The code of the
// server is checked without the types of a browser, on purpose: nothing of
// the server may reach for `document`. So the little of a page that these
// functions touch is described here, and they start from the element or
// from the global object they are handed, never from a global name.

interface Text {
  readonly textContent: string | null;
}
interface PageDocument {
  readonly activeElement: unknown;
  readonly getElementById: (id: string) => Text | null;
  readonly querySelectorAll: (selector: string) => Iterable<Text>;
  readonly addEventListener: (type: string, listener: (event: PolicyEvent) => void) => void;
}
interface PageElement {
  readonly ownerDocument: PageDocument;
  readonly getAttribute: (name: string) => string | null;
  readonly setAttribute: (name: string, value: string) => void;
  readonly closest: (selector: string) => unknown;
  readonly contains: (other: unknown) => boolean;
}
interface PolicyEvent {
  readonly violatedDirective: string;
  readonly blockedURI: string;
  readonly sample: string;
}
interface Store {
  readonly length: number;
  readonly key: (index: number) => string | null;
}
interface PageGlobal {
  readonly document: PageDocument;
  readonly navigator: object;
  readonly localStorage: Store;
  readonly sessionStorage: Store;
  readonly indexedDB: { readonly databases: () => Promise<{ readonly name?: string }[]> };
  readonly caches: { readonly keys: () => Promise<string[]> };
  violationsOfThePolicy?: string[];
}

/** Whether focus is on the element. */
export const isFocused = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element: PageElement) => element.ownerDocument.activeElement === element);

/** Whether focus is on the element or inside it. */
export const holdsFocus = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element: PageElement) => element.contains(element.ownerDocument.activeElement));

/** Whether the element is in a part of the page that cannot be reached: by pointer, keyboard or reader. */
export const isInert = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element: PageElement) => element.closest('[inert]') !== null);

/** What `aria-describedby` of the element points at, as one text. */
export const descriptionOf = (locator: Locator): Promise<string> =>
  locator.evaluate((element: PageElement) =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => element.ownerDocument.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim(),
  );

/** Writes a mark on the element, to find out later whether it is still the same one. */
export const mark = (locator: Locator, value: string): Promise<void> =>
  locator.evaluate((element: PageElement, written: string) => {
    element.setAttribute('data-marked-by-the-test', written);
  }, value);

/** The mark `mark` wrote, or null on an element that was made after it. */
export const markOf = (locator: Locator): Promise<string | null> =>
  locator.getAttribute('data-marked-by-the-test');

/** The style elements in the page: what a library wrote, since the admin writes none. */
export const writtenStyles = (page: Page): Promise<string[]> =>
  page.evaluate(() =>
    [...(globalThis as unknown as PageGlobal).document.querySelectorAll('style')].map((style) =>
      (style.textContent ?? '').replace(/\s+/g, ' '),
    ),
  );

/**
 * From now on, every refusal of the content security policy in the pages
 * of this one is written down. Call it before the page loads.
 */
export const recordViolations = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const page = globalThis as unknown as PageGlobal;
    const found: string[] = [];
    page.violationsOfThePolicy = found;
    page.document.addEventListener('securitypolicyviolation', (event) => {
      found.push(`${event.violatedDirective} ${event.blockedURI} ${event.sample}`.trim());
    });
  });
};

/** What `recordViolations` wrote down. */
export const violationsOf = (page: Page): Promise<string[]> =>
  page.evaluate(() => (globalThis as unknown as PageGlobal).violationsOfThePolicy ?? []);

/**
 * Makes iOS of the browser for React Aria, which reads
 * `navigator.userAgentData.platform` and then `navigator.platform`. The
 * emulated device of Playwright changes neither, so without this the code
 * for iOS never runs and a test of it proves nothing. Call it before the
 * page loads.
 */
export const seeIos = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const navigator: object = Object.getPrototypeOf(
      (globalThis as unknown as PageGlobal).navigator,
    ) as object;
    Object.defineProperty(navigator, 'platform', { get: () => 'iPhone' });
    Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
  });
};

/** Whether the browser gave the page a process of its own (ADR 0145). */
export const isIsolated = (page: Page): Promise<boolean> =>
  page.evaluate(
    () => (globalThis as unknown as { crossOriginIsolated: boolean }).crossOriginIsolated,
  );

/** The features of the browser that the page may still use, of the ones named. */
export const allowedOf = (page: Page, features: readonly string[]): Promise<string[]> =>
  page.evaluate(
    (names) => {
      const policy = (
        globalThis as unknown as {
          document: { featurePolicy?: { allowsFeature: (name: string) => boolean } };
        }
      ).document.featurePolicy;
      return policy === undefined
        ? ['no featurePolicy']
        : names.filter((name) => policy.allowsFeature(name));
    },
    [...features],
  );

/** What the page has kept in the browser, by store: the names, not the values. */
export interface Kept {
  readonly localStorage: string[];
  readonly sessionStorage: string[];
  readonly indexedDB: string[];
  readonly caches: string[];
}

/** Every name under which the page has kept something in a store of the browser. */
export const keptBy = (page: Page): Promise<Kept> =>
  page.evaluate(async () => {
    const page = globalThis as unknown as PageGlobal;
    const keys = (store: Store): string[] =>
      Array.from({ length: store.length }, (_, index) => store.key(index) ?? '');
    return {
      localStorage: keys(page.localStorage),
      sessionStorage: keys(page.sessionStorage),
      indexedDB: (await page.indexedDB.databases()).map((database) => database.name ?? ''),
      caches: await page.caches.keys(),
    };
  });

/** The one entry of `localStorage` under the name, or null. */
export const keptUnder = (page: Page, name: string): Promise<string | null> =>
  page.evaluate(
    (key) =>
      (
        globalThis as unknown as { localStorage: { getItem: (key: string) => string | null } }
      ).localStorage.getItem(key),
    name,
  );

// What a page of another origin can make a browser send without asking the
// server first (a "simple" request: no preflight), for the test of ADR 0198.

interface SendingGlobal {
  readonly fetch: (
    url: string,
    init: { method: string; mode: string; credentials: string },
  ) => Promise<{ readonly type: string }>;
  readonly document: {
    readonly body: { readonly append: (element: unknown) => void };
    readonly createElement: (name: 'form') => {
      method: string;
      action: string;
      readonly submit: () => void;
    };
  };
}

/**
 * A `POST` without a body and without a header of the page's own, as a
 * `fetch` that does not ask to read the answer. Resolves to the type of the
 * response the page got: `opaque`, of which it can read nothing.
 */
export const postWithoutAsking = (page: Page, url: string): Promise<string> =>
  page.evaluate(async (target) => {
    try {
      const response = await (globalThis as unknown as SendingGlobal).fetch(target, {
        method: 'POST',
        mode: 'no-cors',
        credentials: 'include',
      });
      return response.type;
    } catch {
      return 'nothing';
    }
  }, url);

/** The same `POST` as a form the page submits itself: the browser goes to the address. */
export const submitFormTo = (page: Page, url: string): Promise<void> =>
  page.evaluate((target) => {
    const { document } = globalThis as unknown as SendingGlobal;
    const form = document.createElement('form');
    form.method = 'post';
    form.action = target;
    document.body.append(form);
    form.submit();
  }, url);
