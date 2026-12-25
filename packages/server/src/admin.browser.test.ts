import { createAdminClient, type AdminClient, type AdminDocument } from '@skelacms/sdk';
import { createServer, type Server } from 'node:http';

import { type Browser, chromium, devices, type Locator, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest';

import { type AdminPage, openAdminPage } from './testing/admin-page.ts';
import { ADMIN_FEATURES_OFF } from './http-baseline.ts';
import {
  descriptionOf,
  holdsFocus,
  isFocused,
  allowedOf,
  isInert,
  isIsolated,
  keptUnder,
  mark,
  markOf,
  postWithoutAsking,
  submitFormTo,
  writtenStyles,
} from './testing/in-page.ts';
import { type RunningServer, startTestServer } from './testing/running-server.ts';
import { testBrowserFrom } from './testing/test-browser.ts';

// The admin in a real browser, on the server as the command starts it and
// a real database (plan repository, ADR 0130, 0135, 0139, 0140). What the
// tests in a simulated DOM cannot see is held here: the content security
// policy as a browser applies it, the stylesheets, where focus really is,
// and what the accessibility tree says to a screen reader.
//
// A snapshot below is the accessibility tree of a part of the page, as
// Playwright reads it from the browser. It is what a screen reader has to
// work with: when one changes, read it as a reader would hear it.
//
// Every test ends with `done`: no violation of the policy, no dialog of the
// browser itself, no error but the ones the test names and no warning,
// a page that is cross-origin isolated with its features off, no request to
// anything but the admin of this server, and nothing kept in the browser
// but the preferences (ADR 0137).

const launch = testBrowserFrom(inject('testBrowser'), inject('inCi'));

let server: RunningServer;
let client: AdminClient;
let browser: Browser;

function valueOf<Value>(outcome: { ok: true; value: Value } | { ok: false; code: string }): Value {
  if (!outcome.ok) throw new Error(`The call ended in ${outcome.code}.`);
  return outcome.value;
}

const create = async (title: string, more: Record<string, string> = {}): Promise<AdminDocument> =>
  valueOf(
    await client.create(
      'articles',
      { title, status: 'idea', publishedOn: '2026-12-01', ...more },
      { locale: 'hr' },
    ),
  );

const PREFERENCES = 'skelacms.admin.preferences';

/**
 * Presses "Save" and waits for the answer of the server to that save. For a
 * second save of one form: "Saved." of the save before is still on the
 * screen, so waiting for that text alone says nothing of this save, and a
 * read right after it may come before the save.
 */
const saveAgain = async (page: Page, form: Locator): Promise<void> => {
  const answered = page.waitForResponse((response) => response.request().method() === 'PATCH');
  await form.getByRole('button', { name: 'Save' }).click();
  await answered;
  await form.getByRole('status').getByText('Saved.').waitFor();
};

const done = async (admin: AdminPage, expectedErrors: readonly RegExp[] = []): Promise<void> => {
  expect(await admin.violations()).toEqual([]);
  expect(admin.browserDialogs()).toBe(0);
  expect(admin.errors.filter((error) => !expectedErrors.some((one) => one.test(error)))).toEqual(
    [],
  );
  expect(admin.errors.length).toBe(expectedErrors.length);

  // The console said nothing else either: a browser warns there about a
  // header it cannot read and about a feature it does not know (ADR 0144).
  expect(admin.said).toEqual([]);
  // The page has a process of its own (ADR 0145), and none of the features
  // of the browser that the admin switches off (ADR 0144).
  expect(await isIsolated(admin.page)).toBe(true);
  expect(await allowedOf(admin.page, ADMIN_FEATURES_OFF)).toEqual([]);

  // What the application asks for when it runs: this server, and of it the admin only.
  const elsewhere = admin.requests.filter((address) => {
    const { origin, pathname } = new URL(address);
    return !(origin === server.base && (pathname === '/admin' || pathname.startsWith('/admin/')));
  });
  expect(elsewhere).toEqual([]);
  expect(admin.requests.length).toBeGreaterThan(2);

  // What is left in the browser after the session: the preferences, and of them two members.
  const kept = await admin.kept();
  expect(kept).toEqual({
    localStorage: kept.localStorage.length === 0 ? [] : [PREFERENCES],
    sessionStorage: [],
    indexedDB: [],
    caches: [],
    cookies: [],
  });
  const preferences = await keptUnder(admin.page, PREFERENCES);
  if (preferences !== null) {
    expect(Object.keys(JSON.parse(preferences) as object).sort()).toEqual(
      ['contentLocale', 'language', 'version'].filter((key) => preferences.includes(`"${key}"`)),
    );
    expect(preferences.length).toBeLessThan(100);
  }
  await admin.close();
};

describe.skipIf(launch === undefined)('the admin in a browser', () => {
  beforeAll(async () => {
    server = await startTestServer('skelatest_adminbrowser');
    client = createAdminClient({ baseUrl: server.base });
    browser = await chromium.launch(launch);
    for (const title of ['Kava iz Etiopije', 'Kava iz Brazila', 'Zeleni čaj', 'Crni čaj']) {
      await create(title);
    }
  });

  afterAll(async () => {
    await browser.close();
    expect(await server.stop()).toBe(0);
  });

  const open = async (
    path: string,
    options: Parameters<typeof openAdminPage>[1] = {},
    asIos = false,
  ): Promise<AdminPage> => {
    const admin = await openAdminPage(browser, options, asIos);
    await admin.page.goto(`${server.base}${path}`);
    return admin;
  };
  const openForm = async (
    document: AdminDocument,
    options: Parameters<typeof openAdminPage>[1] = {},
    asIos = false,
  ): Promise<AdminPage> => {
    const admin = await open(
      `/admin/collections/articles/${document.id}?locale=hr`,
      options,
      asIos,
    );
    await admin.page.getByRole('textbox', { name: /^Title/ }).waitFor();
    return admin;
  };

  describe('the list', () => {
    test('says how many documents the filter left in a live region that stays in the page', async () => {
      const admin = await open('/admin/collections/articles?locale=hr');
      const { page } = admin;
      await page.getByRole('table').waitFor();
      const region = page.getByRole('status');

      expect(await region.textContent()).toMatch(/^\d+ documents shown$/);
      await mark(region, 'before the filter');
      expect(await admin.accessibilityProblems()).toEqual([]);

      await page.getByRole('searchbox', { name: 'Filter by title' }).fill('Kava iz');
      await page.getByRole('table', { name: '2 documents shown' }).waitFor();

      // The same element with another text: that is what a reader announces.
      expect(await region.textContent()).toBe('2 documents shown');
      expect(await markOf(region)).toBe('before the filter');
      expect(await page.getByRole('main').getByRole('searchbox').ariaSnapshot()).toBe(
        '- searchbox "Filter by title": Kava iz',
      );
      expect(await page.getByRole('row').first().ariaSnapshot()).toMatchInlineSnapshot(`
        "- row "Title Status Last changed (Europe/Zagreb)":
          - columnheader "Title"
          - columnheader "Status"
          - columnheader "Last changed (Europe/Zagreb)""
      `);

      await page.getByRole('searchbox', { name: 'Filter by title' }).fill('nema takvog');
      await page.getByText('No document matches the filter.').waitFor();
      expect(await region.textContent()).toBe('No document matches the filter.');
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });
  });

  describe('the form', () => {
    test('names every field, with its required mark and what describes it', async () => {
      const admin = await openForm(await create('Bijeli čaj', { body: 'Pupoljci.' }));
      const { page } = admin;

      expect(await page.locator('form').ariaSnapshot()).toMatchInlineSnapshot(`
        "- status
        - text: Title (required)
        - textbox "Title (required)": Bijeli čaj
        - text: 10 / 200 slug (required to publish)
        - textbox "slug (required to publish)": bijeli-caj
        - text: Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Title". Body
        - textbox "Body": Pupoljci.
        - text: Status (required)
        - combobox "Status (required)":
          - option "Not chosen"
          - option "Idea" [selected]
          - option "Writing"
          - option "Ready"
        - text: Published on (required to publish)
        - group "Published on (required to publish)":
          - spinbutton "month, Published on (required to publish)": "12"
          - spinbutton "day, Published on (required to publish)": "1"
          - spinbutton "year, Published on (required to publish)": "2026"
        - text: Internal notes
        - textbox "Internal notes"
        - text: For editors only. It is never published. 0 / 200
        - button "Save"
        - button "Publish""
      `);
      expect(await descriptionOf(page.getByRole('textbox', { name: /^Title/ }))).toBe('10 / 200');
      expect(await descriptionOf(page.getByRole('textbox', { name: /^Internal notes/ }))).toBe(
        'For editors only. It is never published. 0 / 200',
      );
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('a form with a field of every type: a required boolean is a choice of three until the document holds a value and a switch after, one that is not required stays a choice of three (ADR 0147, 0155)', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr');
      const { page } = admin;
      await page.getByRole('textbox', { name: /^Name/ }).waitFor();

      // A new document: nobody answered, so neither boolean is a switch.
      // "Active" has a default the form does not know; "Not set" leaves it to the server.
      expect(await page.locator('form').ariaSnapshot()).toMatchInlineSnapshot(`
        "- status
        - text: Name (required)
        - textbox "Name (required)"
        - text: 0 / 120 Code
        - textbox "Code"
        - text: Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Name". Kind
        - combobox "Kind":
          - option "Not chosen" [selected]
          - option "Small"
          - option "Medium"
          - option "Large"
        - text: Day
        - group "Day":
          - spinbutton "month, Day": mm
          - spinbutton "day, Day": dd
          - spinbutton "year, Day": yyyy
        - text: Count
        - textbox "Count"
        - text: "-10 – 1000 Rank"
        - textbox "Rank"
        - text: Weight
        - textbox "Weight"
        - text: "A number with a point, for example 2.5. Decimals at most: 2. -1.50 – 9999.99 Ratio"
        - textbox "Ratio"
        - text: "A number with a point, for example 2.5. Decimals at most: 10. Starts"
        - group "Starts":
          - spinbutton "month, Starts": mm
          - spinbutton "day, Starts": dd
          - spinbutton "year, Starts": yyyy
          - spinbutton "hour, Starts": ––
          - spinbutton "minute, Starts": ––
          - spinbutton "second, Starts": ––
        - text: "Time zone: Europe/Zagreb. Seen"
        - group "Seen":
          - spinbutton "month, Seen": mm
          - spinbutton "day, Seen": dd
          - spinbutton "year, Seen": yyyy
          - spinbutton "hour, Seen": ––
          - spinbutton "minute, Seen": ––
          - spinbutton "second, Seen": ––
        - text: "Time zone: Europe/Zagreb."
        - group "Price":
          - text: Price
          - paragraph: "A number with a point, for example 2.5. Decimals at most: 2. 0.00 – 999999.99"
          - text: Amount in EUR
          - textbox "Amount in EUR"
        - group "Fee":
          - text: Fee
          - paragraph: "A number with a point, for example 2.5. Decimals at most: 2."
          - text: Amount
          - textbox "Amount"
          - text: Currency
          - combobox "Currency":
            - option "EUR" [selected]
            - option "JPY"
            - option "BHD"
        - text: Done
        - combobox "Done":
          - option "Not set" [selected]
          - option "Yes"
          - option "No"
        - text: Active (required to publish)
        - combobox "Active (required to publish)":
          - option "Not set" [selected]
          - option "Yes"
          - option "No"
        - text: Payload
        - textbox "Payload"
        - text: "Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. Internal"
        - textbox "Internal"
        - text: "For editors only. It is never published. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order."
        - group "Labels":
          - text: Labels
          - checkbox "New"
          - text: New
          - checkbox "Sale"
          - text: Sale
          - checkbox "Eco"
          - text: Eco
        - group "Marks":
          - text: Marks
          - checkbox "say \\"hi\\""
          - text: say "hi"
          - checkbox "one,two"
          - text: one,two
          - 'checkbox "{curly}"'
          - text: "{curly}"
          - checkbox "back\\\\slash"
          - text: back\\slash
          - checkbox "NULL"
          - text: "NULL"
        - group "Flags":
          - text: Flags For editors only. It is never published.
          - checkbox "review"
          - text: review
          - checkbox "legal"
          - text: legal
          - checkbox "urgent"
          - text: urgent
        - group "Channels":
          - text: Channels
          - checkbox "Web"
          - text: Web
          - checkbox "Newsletter"
          - text: Newsletter
          - checkbox "Print"
          - text: Print
        - button "Save""
      `);

      await page.getByRole('textbox', { name: /^Name/ }).fill('Uzorak iz preglednika');
      await page.getByRole('textbox', { name: /^Count/ }).fill('12');
      // Typed, so that the clock of the server does not fill it: what is shown after the save is known.
      await page.getByRole('spinbutton', { name: 'month, Seen' }).click();
      await page.keyboard.type('06152026103005');
      await page.getByRole('combobox', { name: /^Done/ }).selectOption('No');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByRole('switch', { name: /^Active/ }).waitFor();

      // Saved: "Active" is required and the server filled it from its default, so
      // it is a switch, and it is on. "Done" is not required: it holds a value
      // now and stays a choice of three, since "Not set" is an answer it may have.
      expect(await page.locator('form').ariaSnapshot()).toMatchInlineSnapshot(`
        "- status
        - text: Name (required)
        - textbox "Name (required)": Uzorak iz preglednika
        - text: 21 / 120 Code
        - textbox "Code": uzorak-iz-preglednika
        - text: Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Name". Kind
        - combobox "Kind":
          - option "Not chosen" [selected]
          - option "Small"
          - option "Medium"
          - option "Large"
        - text: Day
        - group "Day":
          - spinbutton "month, Day": mm
          - spinbutton "day, Day": dd
          - spinbutton "year, Day": yyyy
        - text: Count
        - textbox "Count": "12"
        - text: "-10 – 1000 Rank"
        - textbox "Rank"
        - text: Weight
        - textbox "Weight"
        - text: "A number with a point, for example 2.5. Decimals at most: 2. -1.50 – 9999.99 Ratio"
        - textbox "Ratio"
        - text: "A number with a point, for example 2.5. Decimals at most: 10. Starts"
        - group "Starts":
          - spinbutton "month, Starts": mm
          - spinbutton "day, Starts": dd
          - spinbutton "year, Starts": yyyy
          - spinbutton "hour, Starts": ––
          - spinbutton "minute, Starts": ––
          - spinbutton "second, Starts": ––
        - text: "Time zone: Europe/Zagreb. Seen"
        - group "Seen":
          - spinbutton "month, Seen": "6"
          - spinbutton "day, Seen": "15"
          - spinbutton "year, Seen": "2026"
          - spinbutton "hour, Seen": "10"
          - spinbutton "minute, Seen": "30"
          - spinbutton "second, Seen": "05"
        - text: "Time zone: Europe/Zagreb."
        - group "Price":
          - text: Price
          - paragraph: "A number with a point, for example 2.5. Decimals at most: 2. 0.00 – 999999.99"
          - text: Amount in EUR
          - textbox "Amount in EUR"
        - group "Fee":
          - text: Fee
          - paragraph: "A number with a point, for example 2.5. Decimals at most: 2."
          - text: Amount
          - textbox "Amount"
          - text: Currency
          - combobox "Currency":
            - option "EUR" [selected]
            - option "JPY"
            - option "BHD"
        - text: Done
        - combobox "Done":
          - option "Not set"
          - option "Yes"
          - option "No" [selected]
        - switch "Active (required to publish)" [checked]
        - text: Active (required to publish) Payload
        - textbox "Payload"
        - text: "Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. Internal"
        - textbox "Internal"
        - text: "For editors only. It is never published. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order."
        - group "Labels":
          - text: Labels
          - checkbox "New"
          - text: New
          - checkbox "Sale"
          - text: Sale
          - checkbox "Eco"
          - text: Eco
        - group "Marks":
          - text: Marks
          - checkbox "say \\"hi\\""
          - text: say "hi"
          - checkbox "one,two"
          - text: one,two
          - 'checkbox "{curly}"'
          - text: "{curly}"
          - checkbox "back\\\\slash"
          - text: back\\slash
          - checkbox "NULL"
          - text: "NULL"
        - group "Flags":
          - text: Flags For editors only. It is never published.
          - checkbox "review" [checked]
          - text: review
          - checkbox "legal"
          - text: legal
          - checkbox "urgent"
          - text: urgent
        - group "Channels":
          - text: Channels
          - checkbox "Web"
          - text: Web
          - checkbox "Newsletter"
          - text: Newsletter
          - checkbox "Print"
          - text: Print
        - button "Save"
        - button "Publish""
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);

      // The switch is turned by keyboard, and a save sends false, which is a value.
      const active = page.getByRole('switch', { name: /^Active/ });
      await active.focus();
      await page.keyboard.press('Space');
      await page.getByRole('combobox', { name: /^Done/ }).selectOption('Not set');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();

      // Both cases after the second save: the switch is off, and the field
      // that is not required was cleared, which a switch could not have done.
      expect(await active.isChecked()).toBe(false);
      const cleared = page.getByRole('combobox', { name: /^Done/ });
      expect(await cleared.inputValue()).toBe('');
      expect(await page.getByRole('switch').count()).toBe(1);

      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        name: 'Uzorak iz preglednika',
        count: 12,
        done: null,
        active: false,
        _version: 2,
      });
      expect(await isFocused(page.getByRole('button', { name: 'Save' }))).toBe(true);
      await done(admin);
    });

    // Summer time begins in Europe/Zagreb, the zone of the test project, on
    // 29 March 2026: the clock goes from 02:00 to 03:00.
    test('a datetime is typed as a local time of the zone of the project, which is named; a time that does not exist is said, and what is saved is said (ADR 0163)', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr');
      const { page } = admin;
      await page.getByRole('textbox', { name: /^Name/ }).fill('Sat koji ne postoji');
      const starts = page.getByRole('group', { name: 'Starts' });

      await page.getByRole('spinbutton', { name: 'month, Starts' }).click();
      await page.keyboard.type('03292026023000');

      // What was typed stays on the screen, and the description of the
      // control says that it does not exist and which time is saved.
      expect(await starts.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Starts":
          - spinbutton "month, Starts": "3"
          - spinbutton "day, Starts": "29"
          - spinbutton "year, Starts": "2026"
          - spinbutton "hour, Starts": "02"
          - spinbutton "minute, Starts": "30"
          - spinbutton "second, Starts": "00""
      `);
      expect(await descriptionOf(starts)).toMatchInlineSnapshot(
        `"Selected Date: March 29, 2026 at 02:30:00 Time zone: Europe/Zagreb, +02:00. 02:30 does not exist on that day; 03:30 will be saved."`,
      );
      expect(await admin.accessibilityProblems()).toEqual([]);

      await page.getByRole('button', { name: 'Save' }).click();
      await page.getByRole('button', { name: 'Publish' }).waitFor();

      // Saved: the screen shows the time that was saved, and the sentence is gone.
      expect(await starts.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Starts":
          - spinbutton "month, Starts": "3"
          - spinbutton "day, Starts": "29"
          - spinbutton "year, Starts": "2026"
          - spinbutton "hour, Starts": "03"
          - spinbutton "minute, Starts": "30"
          - spinbutton "second, Starts": "00""
      `);
      expect(await descriptionOf(starts)).toMatchInlineSnapshot(
        `"Selected Date: March 29, 2026 at 03:30:00 Time zone: Europe/Zagreb, +02:00."`,
      );

      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      const saved = valueOf(await client.read('samples', id, { locale: 'hr' })) as Record<
        string,
        unknown
      >;
      // 03:30 at +02:00. The field nobody typed is the time the document was created at.
      expect(saved['starts']).toBe('2026-03-29T01:30:00.000Z');
      expect(saved['seen']).toBe(saved['_createdAt']);

      // The day summer time ends: 02:30 occurs twice, the first is taken, and the offset is shown.
      await page.getByRole('spinbutton', { name: 'month, Starts' }).click();
      await page.keyboard.type('10252026023000');
      expect(await descriptionOf(starts)).toMatchInlineSnapshot(
        `"Selected Date: October 25, 2026 at 02:30:00 Time zone: Europe/Zagreb, +02:00."`,
      );
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();
      expect(
        (valueOf(await client.read('samples', id, { locale: 'hr' })) as Record<string, unknown>)[
          'starts'
        ],
      ).toBe('2026-10-25T00:30:00.000Z');
      await done(admin);
    });

    test('a json field is typed as text: what is no JSON, and a number that would not survive, is said at the field and nothing is sent; what is saved is shown as the server holds it (ADR 0177)', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr');
      const { page } = admin;
      const form = page.locator('form');
      const payload = form.getByRole('textbox', { name: /^Payload/ });
      const internal = form.getByRole('textbox', { name: /^Internal/ });
      await payload.waitFor();
      await form.getByRole('textbox', { name: /^Name/ }).fill('Json iz preglednika');

      // Several lines, and what is published is said before anything is typed.
      const payloadId = (await payload.getAttribute('id')) ?? '';
      expect(await form.locator(`textarea[id="${payloadId}"]`).count()).toBe(1);
      expect(await descriptionOf(payload)).toMatchInlineSnapshot(
        `"Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order."`,
      );
      expect(await descriptionOf(internal)).toMatchInlineSnapshot(
        `"For editors only. It is never published. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order."`,
      );

      // Neither is sent: the first does not parse, and the browser would
      // have sent the others as null and as another number.
      const sentBefore = admin.requests.length;
      const said: string[] = [];
      for (const typed of ['{"a": 1,}', '{"n": 1e400}', '[9007199254740993]']) {
        await payload.fill(typed);
        await form.getByRole('button', { name: 'Save' }).click();
        await form.getByRole('alert').first().waitFor();
        expect(await isFocused(payload), typed).toBe(true);
        expect(await payload.getAttribute('aria-invalid'), typed).toBe('true');
        expect(await payload.inputValue()).toBe(typed);
        said.push(await descriptionOf(payload));
      }
      expect(said).toMatchInlineSnapshot(`
        [
          "Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. This is not JSON. Check the quotes, the commas and the brackets.",
          "Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. A number here cannot be saved exactly: it has too many digits or is too large. Put it in quotes to keep it as it is written.",
          "Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. A number here cannot be saved exactly: it has too many digits or is too large. Put it in quotes to keep it as it is written.",
        ]
      `);
      expect(new URL(page.url()).pathname).toBe('/admin/collections/samples/new');
      expect(admin.requests.length).toBe(sentBefore);
      expect(await admin.accessibilityProblems()).toEqual([]);

      // Typed on one line, with markup as a text and the keys in an order jsonb does not keep.
      await payload.fill('{"zebra": [1, 2.50], "b": "<img src=x onerror=alert(1)>", "a": {}}');
      await internal.fill('  [ "only for editors" ]  ');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('button', { name: 'Publish' }).waitFor();

      // The form shows what the server answered: indented, and in the order of the database.
      expect(await payload.inputValue()).toMatchInlineSnapshot(`
        "{
          "a": {},
          "b": "<img src=x onerror=alert(1)>",
          "zebra": [
            1,
            2.5
          ]
        }"
      `);
      expect(await internal.inputValue()).toMatchInlineSnapshot(`
        "[
          "only for editors"
        ]"
      `);
      expect(await page.locator('img').count()).toBe(0);
      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        payload: { zebra: [1, 2.5], b: '<img src=x onerror=alert(1)>', a: {} },
        internal: ['only for editors'],
        _version: 1,
      });

      // Nothing was touched since, though the text is not the one that was typed: a save sends nothing.
      const sentAfter = admin.requests.length;
      await form.getByRole('button', { name: 'Save' }).click();
      await page.getByText('There is nothing to save: nothing was changed.').waitFor();
      expect(admin.requests.length).toBe(sentAfter);

      // Another field is saved beside them, and neither json field is a part of that save.
      await form.getByRole('textbox', { name: /^Count/ }).fill('7');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('status').getByText('Saved.').waitFor();
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        count: 7,
        payload: { zebra: [1, 2.5], b: '<img src=x onerror=alert(1)>', a: {} },
        internal: ['only for editors'],
        _version: 2,
      });

      // Emptied, with only spaces left, it is no value.
      await internal.fill('   ');
      await saveAgain(page, form);
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        internal: null,
        _version: 3,
      });
      await done(admin);
    });

    test('what the server refuses of a json value is said at the field in a sentence of its own', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr');
      const { page } = admin;
      const form = page.locator('form');
      const payload = form.getByRole('textbox', { name: /^Payload/ });
      const internal = form.getByRole('textbox', { name: /^Internal/ });
      await payload.waitFor();
      await form.getByRole('textbox', { name: /^Name/ }).fill('Json koji se odbija');

      // Both parse, so both are sent: the keys and the size are rules of the server (ADR 0136).
      await payload.fill('{"a": {"constructor": 1}}');
      await internal.fill(JSON.stringify({ a: 'č'.repeat(29) }));
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('alert').first().waitFor();

      expect(await isFocused(payload)).toBe(true);
      expect(await descriptionOf(payload)).toMatchInlineSnapshot(
        `"Everything typed here is published, all of it. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. The keys "__proto__", "constructor" and "prototype" cannot be saved."`,
      );
      expect(await descriptionOf(internal)).toMatchInlineSnapshot(
        `"For editors only. It is never published. JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order. This is larger than the field takes."`,
      );
      expect(new URL(page.url()).pathname).toBe('/admin/collections/samples/new');
      expect(await admin.accessibilityProblems()).toEqual([]);

      // "__proto__" is JSON, so it is sent; the server refuses the whole body for the key,
      // at no field, and the form says so in a sentence of its own (ADR 0179).
      await internal.fill('[]');
      await payload.fill('{"a": {"__proto__": {"admin": true}}}');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByText('has the key "__proto__" or "constructor"').waitFor();
      expect(await form.getByRole('alert').first().textContent()).toMatchInlineSnapshot(
        `"Not saved. See what is wrong at the fields below.Outside the fields of this form:Something typed here has the key "__proto__" or "constructor", which cannot be saved. Remove it and save again."`,
      );
      expect(await form.getByText('The body').count()).toBe(0);

      // Deeper than any body may nest: stopped at the field, and nothing is sent.
      const sentBefore = admin.requests.length;
      await payload.fill('['.repeat(40) + ']'.repeat(40));
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByText('This is nested deeper than 10 levels.').waitFor();
      expect(await isFocused(payload)).toBe(true);
      expect(admin.requests.length).toBe(sentBefore);

      // A text, a number and null at the top are sent as they are, and refused as no object and no list.
      await internal.fill('[]');
      const answers: string[] = [];
      for (const typed of ['"text"', '5', 'null']) {
        await payload.fill(typed);
        await form.getByRole('button', { name: 'Save' }).click();
        await form.getByRole('alert').first().waitFor();
        await form.getByText('The value must be an object').waitFor();
        answers.push(await descriptionOf(payload));
        // Typed again, so that the next refusal is a new one.
        await payload.fill('{}');
      }
      expect(new Set(answers).size).toBe(1);
      expect(answers[0]).toContain('The value must be an object in { } or a list in [ ].');
      await done(admin, [
        /status of 400/,
        /status of 400/,
        /status of 400/,
        /status of 400/,
        /status of 400/,
      ]);
    });

    test('a save that passes is said in a live region, and focus stays on the button', async () => {
      const admin = await openForm(await create('Žuti čaj'));
      const { page } = admin;

      await page.getByRole('textbox', { name: /^Body/ }).fill('Rijedak.');
      await page.getByRole('button', { name: 'Save' }).click();
      const said = page.locator('form').getByRole('status');
      await said.getByText('Saved.').waitFor();

      expect(await said.textContent()).toBe('Saved.');
      expect(await isFocused(page.getByRole('button', { name: 'Save' }))).toBe(true);
      await done(admin);
    });

    test('a save the server refuses: focus goes to the field, which is invalid and described by the problem', async () => {
      const admin = await openForm(await create('Plavi čaj'));
      const { page } = admin;
      const slug = page.getByRole('textbox', { name: /^slug/ });

      await slug.fill('Nije Slug');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('alert').first().waitFor();

      expect(await isFocused(slug)).toBe(true);
      expect(await slug.getAttribute('aria-invalid')).toBe('true');
      expect(await descriptionOf(slug)).toMatchInlineSnapshot(
        `"Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Title". A slug has lowercase letters, digits and single hyphens between them, and nothing else."`,
      );
      expect(await page.locator('form').getByRole('alert').first().textContent()).toBe(
        'Not saved. See what is wrong at the fields below.',
      );
      expect(await page.locator('form').ariaSnapshot()).toMatchInlineSnapshot(`
        "- alert:
          - paragraph: Not saved. See what is wrong at the fields below.
        - text: Title (required)
        - textbox "Title (required)": Plavi čaj
        - text: 9 / 200 slug (required to publish)
        - textbox "slug (required to publish)" [invalid]: Nije Slug
        - text: Lowercase letters, digits and hyphens. Left empty in a new document, it is made from the field "Title".
        - paragraph: A slug has lowercase letters, digits and single hyphens between them, and nothing else.
        - text: Body
        - textbox "Body"
        - text: Status (required)
        - combobox "Status (required)":
          - option "Not chosen"
          - option "Idea" [selected]
          - option "Writing"
          - option "Ready"
        - text: Published on (required to publish)
        - group "Published on (required to publish)":
          - spinbutton "month, Published on (required to publish)": "12"
          - spinbutton "day, Published on (required to publish)": "1"
          - spinbutton "year, Published on (required to publish)": "2026"
        - text: Internal notes
        - textbox "Internal notes"
        - text: For editors only. It is never published. 0 / 200
        - button "Save"
        - button "Publish""
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin, [/status of 400/]);
    });
  });

  // The other snapshots are English. This one is what a Croatian reader has to
  // work with (ADR 0138): the texts of ours and the ones the component
  // library brings (the parts of the date) on one screen, with a problem.
  describe('a list of options (ADR 0184)', () => {
    type Described = Record<string, unknown> & {
      options: { value: string; label?: Record<string, string> }[];
    };
    /** The description of the field "labels" in an answer of the admin API, wherever it stands. */
    const labelsOf = (value: unknown): Described | undefined => {
      if (typeof value !== 'object' || value === null) return undefined;
      const record = value as Record<string, unknown>;
      if (record['name'] === 'labels' && Array.isArray(record['options']))
        return record as Described;
      for (const inner of Object.values(record)) {
        const found = labelsOf(inner);
        if (found !== undefined) return found;
      }
      return undefined;
    };
    /**
     * A page that is told another description of "labels" than the server
     * has: what an admin left open sees after the definition changed, and
     * the way to a field the test project does not have.
     */
    const openWith = async (
      path: string,
      change: (labels: Described) => void,
    ): Promise<AdminPage> => {
      const admin = await openAdminPage(browser);
      await admin.page.route('**/admin/api/collections', async (route) => {
        const response = await route.fetch();
        const body: unknown = await response.json();
        const labels = labelsOf(body);
        if (labels === undefined) throw new Error('The description has no field "labels".');
        change(labels);
        await route.fulfill({ response, json: body });
      });
      await admin.page.goto(`${server.base}${path}`);
      return admin;
    };
    /**
     * Checks or unchecks an option as a hand does: by its label. The input
     * of a checkbox is there for the keyboard and for a screen reader, and
     * is under the box that is drawn.
     */
    const tick = (group: Locator, name: string): Promise<void> =>
      group
        .locator('label')
        .filter({ hasText: new RegExp(`^${name}$`) })
        .click();
    const sample = async (name: string, more: Record<string, unknown>): Promise<AdminDocument> =>
      valueOf(await client.create('samples', { name, ...more }, { locale: 'hr' }));
    const read = async (id: string): Promise<Record<string, unknown>> =>
      valueOf(await client.read('samples', id, { locale: 'hr' }));

    test('is a group of checkboxes under the label of the field: empty in a new document, and with what the document holds checked; Tab and Space are all it takes', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr');
      const { page } = admin;
      const form = page.locator('form');
      const labels = form.getByRole('group', { name: 'Labels' });
      await labels.waitFor();

      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels":
          - text: Labels
          - checkbox "New"
          - text: New
          - checkbox "Sale"
          - text: Sale
          - checkbox "Eco"
          - text: Eco"
      `);
      // A private one says so, in a text that describes the group.
      const flags = form.getByRole('group', { name: 'Flags' });
      expect(await flags.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Flags":
          - text: Flags For editors only. It is never published.
          - checkbox "review"
          - text: review
          - checkbox "legal"
          - text: legal
          - checkbox "urgent"
          - text: urgent"
      `);
      expect(await descriptionOf(flags)).toMatchInlineSnapshot(
        `"For editors only. It is never published."`,
      );
      expect(await admin.accessibilityProblems()).toEqual([]);

      // The keyboard: each checkbox is a stop of Tab, and Space checks it.
      await form.getByRole('textbox', { name: /^Name/ }).fill('Lista iz preglednika');
      const boxes = labels.getByRole('checkbox');
      await boxes.nth(0).focus();
      await page.keyboard.press('Tab');
      expect(await isFocused(boxes.nth(1))).toBe(true);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      expect(await isFocused(boxes.nth(2))).toBe(true);
      await page.keyboard.press('Space');
      await page.keyboard.press('Tab');
      expect(await holdsFocus(labels)).toBe(false);
      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels":
          - text: Labels
          - checkbox "New"
          - text: New
          - checkbox "Sale" [checked]
          - text: Sale
          - checkbox "Eco" [checked]
          - text: Eco"
      `);

      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('button', { name: 'Publish' }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      // The checked options, in the order of the definition; the private list got its default.
      expect(await read(id)).toMatchObject({ labels: ['sale', 'eco'], flags: ['review'] });
      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels":
          - text: Labels
          - checkbox "New"
          - text: New
          - checkbox "Sale" [checked]
          - text: Sale
          - checkbox "Eco" [checked]
          - text: Eco"
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('a list nobody touched is not sent, also when the server holds it in another order; a change sends the checked options in the order of the definition, and unchecking all sends no value', async () => {
      // Written through the API in an order that is not the one of the definition.
      const document = await sample('Lista drugim redom', { labels: ['eco', 'new'] });
      const admin = await open(`/admin/collections/samples/${document.id}?locale=hr`);
      const { page } = admin;
      const form = page.locator('form');
      const labels = form.getByRole('group', { name: 'Labels' });
      await labels.waitFor();
      expect(
        await Promise.all((await labels.getByRole('checkbox').all()).map((box) => box.isChecked())),
      ).toEqual([true, false, true]);

      const sentBefore = admin.requests.length;
      await form.getByRole('button', { name: 'Save' }).click();
      await page.getByText('There is nothing to save: nothing was changed.').waitFor();
      expect(admin.requests.length).toBe(sentBefore);
      expect(await read(document.id)).toMatchObject({ labels: ['eco', 'new'], _version: 1 });

      // Checked and unchecked again: the same set, so still nothing to send.
      await tick(labels, 'Sale');
      await tick(labels, 'Sale');
      await form.getByRole('button', { name: 'Save' }).click();
      await page.getByText('There is nothing to save: nothing was changed.').waitFor();
      expect(admin.requests.length).toBe(sentBefore);

      await tick(labels, 'Sale');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('status').getByText('Saved.').waitFor();
      expect(await read(document.id)).toMatchObject({
        labels: ['new', 'sale', 'eco'],
        _version: 2,
      });

      for (const name of ['New', 'Sale', 'Eco']) await tick(labels, name);
      await saveAgain(page, form);
      expect(await read(document.id)).toMatchObject({ labels: null, _version: 3 });
      await done(admin);
    });

    test('with a description that lacks an option the document holds, the element is one more checkbox, checked, and it is kept when another option is checked (ADR 0184)', async () => {
      const document = await sample('Lista sa starim opisom', { labels: ['new', 'eco'] });
      // The page was opened before "eco" became an option: its description has two.
      const admin = await openWith(
        `/admin/collections/samples/${document.id}?locale=hr`,
        (labels) => {
          labels.options = labels.options.filter((option) => option.value !== 'eco');
        },
      );
      const { page } = admin;
      const form = page.locator('form');
      const labels = form.getByRole('group', { name: 'Labels' });
      await labels.waitFor();

      // The element the page does not know has its value as its label.
      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels":
          - text: Labels
          - checkbox "New" [checked]
          - text: New
          - checkbox "Sale"
          - text: Sale
          - checkbox "eco" [checked]
          - text: eco"
      `);

      await tick(labels, 'Sale');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('status').getByText('Saved.').waitFor();
      // ["new", "sale", "eco"], and not ["new", "sale"]: what the page does not know is not lost.
      expect(await read(document.id)).toMatchObject({
        labels: ['new', 'sale', 'eco'],
        _version: 2,
      });
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('an element the server refuses is said at the group with the label of its option, every checkbox is invalid, and the focus is on the first', async () => {
      const document = await sample('Lista s odbijenim izborom', { labels: ['new'] });
      // The other way round: the page still offers an option the definition lost.
      const admin = await openWith(
        `/admin/collections/samples/${document.id}?locale=hr`,
        (labels) => {
          labels.options = [...labels.options, { value: 'gone', label: { en: 'Clearance' } }];
        },
      );
      const { page } = admin;
      const form = page.locator('form');
      const labels = form.getByRole('group', { name: 'Labels' });
      await labels.waitFor();

      await tick(labels, 'Clearance');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('alert').first().waitFor();

      // The problem was at ["labels", 1]: the second element of what was sent.
      expect(await descriptionOf(labels)).toMatchInlineSnapshot(
        `"Clearance: This is not one of the choices of the field."`,
      );
      expect(await isFocused(labels.getByRole('checkbox').first())).toBe(true);
      expect(
        await Promise.all(
          (await labels.getByRole('checkbox').all()).map((box) => box.getAttribute('aria-invalid')),
        ),
      ).toEqual(['true', 'true', 'true', 'true']);
      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels":
          - text: Labels
          - paragraph: "Clearance: This is not one of the choices of the field."
          - checkbox "New" [checked] [invalid]
          - text: New
          - checkbox "Sale" [invalid]
          - text: Sale
          - checkbox "Eco" [invalid]
          - text: Eco
          - checkbox "Clearance" [checked] [invalid]
          - text: Clearance"
      `);
      expect(await read(document.id)).toMatchObject({ labels: ['new'], _version: 1 });
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin, [/400/]);
    });

    test('a required one says so in the name of the group, and with nothing checked a save is stopped in the browser with the focus on the first checkbox', async () => {
      // No list of the test project is required on every save: the description says it is.
      const admin = await openWith('/admin/collections/samples/new?locale=hr', (labels) => {
        labels['required'] = 'always';
      });
      const { page } = admin;
      const form = page.locator('form');
      const labels = form.getByRole('group', { name: 'Labels (required)' });
      await labels.waitFor();
      await form.getByRole('textbox', { name: /^Name/ }).fill('Obavezna lista');

      const sentBefore = admin.requests.length;
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('alert').first().waitFor();
      expect(admin.requests.length).toBe(sentBefore);
      expect(await isFocused(labels.getByRole('checkbox').first())).toBe(true);
      expect(await labels.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Labels (required)":
          - text: Labels (required)
          - paragraph: This field must have a value.
          - checkbox "New" [invalid]
          - text: New
          - checkbox "Sale" [invalid]
          - text: Sale
          - checkbox "Eco" [invalid]
          - text: Eco"
      `);
      expect(await descriptionOf(labels)).toMatchInlineSnapshot(`"This field must have a value."`);
      expect(new URL(page.url()).pathname).toBe('/admin/collections/samples/new');
      expect(await admin.accessibilityProblems()).toEqual([]);

      await tick(labels, 'Eco');
      await form.getByRole('button', { name: 'Save' }).click();
      await form.getByRole('button', { name: 'Publish' }).waitFor();
      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(await read(id)).toMatchObject({ labels: ['eco'] });
      await done(admin);
    });
  });

  describe('in Croatian', () => {
    test('a decimal is typed with the comma of Croatian and sent with a point; a point is said at the field and nothing is sent (ADR 0166)', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr', { locale: 'hr-HR' });
      const { page } = admin;
      const form = page.locator('form');
      const weight = form.getByRole('textbox', { name: /^Težina/ });
      await weight.waitFor();
      await form.getByRole('textbox').first().fill('Teret iz preglednika');

      expect(await descriptionOf(weight)).toMatchInlineSnapshot(
        `"Broj sa zarezom, na primjer 2,5. Decimala najviše: 2. -1,50 – 9999,99"`,
      );
      expect(await weight.getAttribute('inputmode')).toBe('decimal');

      // In Croatian a point separates thousands: "1.234" is not guessed to
      // be one and a bit. It is said at the field, and no request is made.
      const sentBefore = admin.requests.length;
      for (const typed of ['1.234', '2.5', '1.234,5']) {
        await weight.fill(typed);
        await form.getByRole('button', { name: 'Spremi' }).click();
        await form.getByRole('alert').first().waitFor();
        expect(await isFocused(weight), typed).toBe(true);
        expect(await weight.inputValue()).toBe(typed);
      }
      expect(await descriptionOf(weight)).toMatchInlineSnapshot(
        `"Broj sa zarezom, na primjer 2,5. Decimala najviše: 2. -1,50 – 9999,99 Za decimale upiši zarez (2,5); tisućice ne odvajaj."`,
      );
      expect(new URL(page.url()).pathname).toBe('/admin/collections/samples/new');
      expect(admin.requests.length).toBe(sentBefore);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await weight.fill('2,5');
      await form.getByRole('button', { name: 'Spremi' }).click();
      await form.getByRole('button', { name: 'Objavi' }).waitFor();

      // Sent as "2.5"; the column holds two decimals, and the form shows
      // what it holds, with the comma of the language of the interface.
      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        name: 'Teret iz preglednika',
        weight: '2.50',
        _version: 1,
      });
      expect(await form.getByRole('textbox', { name: /^Težina/ }).inputValue()).toBe('2,50');
      await done(admin);

      // The same document for a reader of English: a point, and a comma is the error.
      const english = await open(`/admin/collections/samples/${id}?locale=hr`);
      const inEnglish = english.page.getByRole('textbox', { name: /^Weight/ });
      await inEnglish.waitFor();
      expect(await inEnglish.inputValue()).toBe('2.50');
      await inEnglish.fill('2,5');
      await english.page.getByRole('button', { name: 'Save' }).click();
      await english.page.locator('form').getByRole('alert').first().waitFor();
      expect(await descriptionOf(inEnglish)).toMatchInlineSnapshot(
        `"A number with a point, for example 2.5. Decimals at most: 2. -1.50 – 9999.99 Use a point for decimals (2.5); do not group thousands."`,
      );
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        weight: '2.50',
        _version: 1,
      });
      await done(english);
    });

    test('money is typed in main units with the comma of Croatian and saved in the smallest unit; a point is said at the amount and nothing is sent (ADR 0172)', async () => {
      const admin = await open('/admin/collections/samples/new?locale=hr', { locale: 'hr-HR' });
      const { page } = admin;
      const form = page.locator('form');
      const price = form.getByRole('group', { name: 'Cijena' });
      const fee = form.getByRole('group', { name: 'Naknada' });
      const amount = price.getByRole('textbox', { name: 'Iznos u EUR' });
      await amount.waitFor();
      await form.getByRole('textbox').first().fill('Cijena iz preglednika');

      // One currency: the code is in the label and there is nothing to choose.
      expect(await price.getByRole('combobox').count()).toBe(0);
      expect(await amount.getAttribute('inputmode')).toBe('decimal');

      // "1.234" is not guessed to be a thousand and more, nor one and a
      // bit; three decimals are not rounded to two. Each is said at the
      // amount, and no request is made.
      const sentBefore = admin.requests.length;
      for (const typed of ['1.234', '21.50', '21,505']) {
        await amount.fill(typed);
        await form.getByRole('button', { name: 'Spremi' }).click();
        await form.getByRole('alert').first().waitFor();
        expect(await isFocused(amount), typed).toBe(true);
        expect(await amount.inputValue()).toBe(typed);
      }
      expect(await descriptionOf(amount)).toMatchInlineSnapshot(
        `"Ovo ima više decimala nego što valuta ima."`,
      );
      expect(new URL(page.url()).pathname).toBe('/admin/collections/samples/new');
      expect(admin.requests.length).toBe(sentBefore);
      expect(await admin.accessibilityProblems()).toEqual([]);

      // What the server refuses is said at the input of its part (ADR 0170):
      // a million euros is above the limit of the field, which the browser does not judge.
      await amount.fill('1000000');
      await form.getByRole('button', { name: 'Spremi' }).click();
      // The sentence of the browser's own stop gives way to the server's.
      await expect.poll(() => descriptionOf(amount)).not.toContain('više decimala');
      expect(admin.requests.length).toBeGreaterThan(sentBefore);
      expect(await amount.getAttribute('aria-invalid')).toBe('true');
      expect(await isFocused(amount)).toBe(true);
      expect(await descriptionOf(amount)).toMatchInlineSnapshot(
        `"Ovo je iznad onoga što polje dopušta."`,
      );
      expect(await price.ariaSnapshot()).toMatchInlineSnapshot(`
        "- group "Cijena":
          - text: Cijena
          - paragraph: "Broj sa zarezom, na primjer 2,5. Decimala najviše: 2. 0,00 – 999999,99"
          - text: Iznos u EUR
          - textbox "Iznos u EUR" [invalid]: "1000000"
          - paragraph: Ovo je iznad onoga što polje dopušta."
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await amount.fill('21,5');
      // Yen have no decimals: 1500 is 1500 of the smallest unit.
      await fee.getByRole('combobox', { name: 'Valuta' }).selectOption('JPY');
      await fee.getByRole('textbox', { name: 'Iznos' }).fill('1500');
      await form.getByRole('button', { name: 'Spremi' }).click();
      await form.getByRole('button', { name: 'Objavi' }).waitFor();

      const id = new URL(page.url()).pathname.split('/').at(-1) ?? '';
      expect(valueOf(await client.read('samples', id, { locale: 'hr' }))).toMatchObject({
        name: 'Cijena iz preglednika',
        price: { amount: '2150', currency: 'EUR' },
        fee: { amount: '1500', currency: 'JPY' },
        _version: 1,
      });
      // The form shows what is stored, with exactly the decimals of the currency.
      expect(
        await form.getByRole('group', { name: 'Cijena' }).getByRole('textbox').inputValue(),
      ).toBe('21,50');
      expect(
        await form.getByRole('group', { name: 'Naknada' }).getByRole('textbox').inputValue(),
      ).toBe('1500');
      expect(
        await form.getByRole('group', { name: 'Naknada' }).getByRole('combobox').inputValue(),
      ).toBe('JPY');
      // The one refused save is the one error the browser logged.
      await done(admin, [/status of 400/]);
    });

    test('a browser that asks for Croatian gets the form, its refused save and the dialog in Croatian', async () => {
      const document = await create('Bijela kava');
      const admin = await open(`/admin/collections/articles/${document.id}?locale=hr`, {
        locale: 'hr-HR',
      });
      const { page } = admin;
      const form = page.locator('form');
      const slug = form.getByRole('textbox').nth(1);
      await slug.waitFor();

      expect(await page.locator('html').getAttribute('lang')).toBe('hr');
      await slug.fill('Nije Slug');
      await form.getByRole('button', { name: 'Spremi' }).click();
      await form.getByRole('alert').first().waitFor();

      expect(await isFocused(slug)).toBe(true);
      expect(await descriptionOf(slug)).toMatchInlineSnapshot(
        `"Mala slova, znamenke i crtice. Ako u novom dokumentu ostane prazno, nastaje iz polja „Naslov”. Slug ima mala slova, znamenke i po jednu crticu između njih, i ništa drugo."`,
      );
      expect(await form.ariaSnapshot()).toMatchInlineSnapshot(`
        "- alert:
          - paragraph: Nije spremljeno. Pogledaj što nije u redu uz polja ispod.
        - text: Naslov (obavezno)
        - textbox "Naslov (obavezno)": Bijela kava
        - text: 11 / 200 slug (obavezno za objavu)
        - textbox "slug (obavezno za objavu)" [invalid]: Nije Slug
        - text: Mala slova, znamenke i crtice. Ako u novom dokumentu ostane prazno, nastaje iz polja „Naslov”.
        - paragraph: Slug ima mala slova, znamenke i po jednu crticu između njih, i ništa drugo.
        - text: Tekst
        - textbox "Tekst"
        - text: Status (obavezno)
        - combobox "Status (obavezno)":
          - option "Nije odabrano"
          - option "Ideja" [selected]
          - option "U pisanju"
          - option "Spremno"
        - text: Datum objave (obavezno za objavu)
        - group "Datum objave (obavezno za objavu)":
          - spinbutton "dan, Datum objave (obavezno za objavu)": "01"
          - spinbutton "mjesec, Datum objave (obavezno za objavu)": "12"
          - spinbutton "godina, Datum objave (obavezno za objavu)": "2026"
        - text: Interne bilješke
        - textbox "Interne bilješke"
        - text: Samo za urednike. Nikad se ne objavljuje. 0 / 200
        - button "Spremi"
        - button "Objavi""
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await page.getByRole('main').getByRole('link').first().click();
      const dialog = page.getByRole('alertdialog');
      await dialog.waitFor();
      expect(await dialog.ariaSnapshot()).toMatchInlineSnapshot(`
        "- alertdialog "Napustiti bez spremanja?":
          - heading "Napustiti bez spremanja?" [level=2]
          - paragraph: Imaš izmjene koje nisu spremljene. Ako odeš, izgubit će se.
          - button "Ostani"
          - button "Napusti bez spremanja""
      `);
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await done(admin, [/status of 400/]);
    });
  });

  describe('a save that another save got ahead of (ADR 0135)', () => {
    test('focus goes to the heading of what changed; the choice is asked for, made by keyboard, and saved', async () => {
      const document = await create('Oolong', { body: 'Prvi.' });
      const admin = await openForm(document);
      const { page } = admin;
      valueOf(
        await client.update(
          'articles',
          { id: document.id, version: document._version },
          { title: 'Oolong iz Fujiana', internalNotes: 'Provjeriti.' },
          { locale: 'hr' },
        ),
      );

      await page.getByRole('textbox', { name: /^Title/ }).fill('Oolong s Tajvana');
      await page.getByRole('textbox', { name: /^Body/ }).fill('Drugi.');
      await page.getByRole('button', { name: 'Save' }).click();
      const region = page.getByRole('region', { name: 'Another save changed this document' });
      await region.waitFor();

      expect(await isFocused(region.getByRole('heading', { level: 2 }))).toBe(true);
      expect(await region.ariaSnapshot()).toMatchInlineSnapshot(`
        "- region "Another save changed this document":
          - heading "Another save changed this document" [level=2]
          - paragraph: Nothing is saved yet. This is what changed since you opened the document; confirm to save.
          - alert
          - group "Title":
            - text: Title
            - paragraph: "You and the other save both changed this. Choose which value to keep. It was: Oolong"
            - 'radio "Keep mine: Oolong s Tajvana"'
            - text: "Keep mine: Oolong s Tajvana"
            - 'radio "Take the other: Oolong iz Fujiana"'
            - text: "Take the other: Oolong iz Fujiana"
          - heading "Body" [level=3]
          - paragraph: Only you changed this. Your value will be saved.
          - term: It was
          - definition: Prvi.
          - term: Yours
          - definition: Drugi.
          - heading "Internal notes" [level=3]
          - paragraph: Only the other save changed this. Its value will be kept.
          - term: It was
          - definition: (empty)
          - term: The other
          - definition: Provjeriti.
          - button "Save with these values"
          - button "Back to my changes""
      `);
      // The form is not shown, to a reader either, while the editor decides.
      expect(await page.getByRole('button', { name: 'Save', exact: true }).count()).toBe(0);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await region.getByRole('button', { name: 'Save with these values' }).click();
      const refused = region.getByRole('alert');
      expect(await refused.textContent()).toBe(
        'Not saved: choose a value for each field that you and the other save both changed.',
      );
      expect(await isFocused(refused)).toBe(true);
      const group = region.getByRole('group', { name: 'Title' });
      expect(await descriptionOf(group)).toMatch(/Choose one of the two\.$/);

      await region.getByRole('radio', { name: /^Keep mine/ }).focus();
      await page.keyboard.press('Space');
      await region.getByRole('button', { name: 'Save with these values' }).click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();

      expect(await page.getByRole('textbox', { name: /^Title/ }).inputValue()).toBe(
        'Oolong s Tajvana',
      );
      expect(await page.getByRole('textbox', { name: /^Internal notes/ }).inputValue()).toBe(
        'Provjeriti.',
      );
      expect(valueOf(await client.read('articles', document.id, { locale: 'hr' }))).toMatchObject({
        title: 'Oolong s Tajvana',
        body: 'Drugi.',
        internalNotes: 'Provjeriti.',
      });
      await done(admin, [/status of 412/]);
    });
  });

  describe('publish and unpublish', () => {
    test('the status is said after each; unpublish asks in a dialog that holds focus, closes on Escape and gives focus back', async () => {
      const admin = await openForm(await create('Pu-erh'));
      const { page } = admin;
      const status = page.getByRole('main').locator('dl').first();

      expect(await status.ariaSnapshot()).toMatchInlineSnapshot(`
        "- term: Status
        - definition: Draft"
      `);
      await page.getByRole('button', { name: 'Publish' }).click();
      const said = page.locator('form').getByRole('status');
      await said.getByText('Published.').waitFor();
      expect(await status.getByRole('definition').first().textContent()).toBe('Published');
      expect(await status.getByRole('term').allTextContents()).toEqual(['Status', 'Published at']);

      const unpublish = page.locator('form').getByRole('button', { name: 'Unpublish' });
      await unpublish.click();
      const dialog = page.getByRole('alertdialog', { name: 'Unpublish this document?' });
      await dialog.waitFor();

      expect(await isFocused(dialog)).toBe(true);
      expect(await dialog.ariaSnapshot()).toMatchInlineSnapshot(`
        "- alertdialog "Unpublish this document?":
          - heading "Unpublish this document?" [level=2]
          - paragraph: It will no longer be public, in any language. The document itself stays.
          - button "Cancel"
          - button "Unpublish""
      `);
      expect(await descriptionOf(dialog)).toBe(
        'It will no longer be public, in any language. The document itself stays.',
      );
      // The page behind the dialog cannot be reached, by pointer, keyboard or reader.
      expect(await isInert(unpublish)).toBe(true);
      await page.keyboard.press('Tab');
      expect(await isFocused(dialog.getByRole('button', { name: 'Cancel' }))).toBe(true);
      await page.keyboard.press('Tab');
      await page.keyboard.press('Tab');
      expect(await holdsFocus(dialog)).toBe(true);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await expect.poll(() => isFocused(unpublish)).toBe(true);
      expect(await status.getByRole('definition').first().textContent()).toBe('Published');

      await unpublish.click();
      await dialog.getByRole('button', { name: 'Unpublish' }).click();
      await said.getByText('Unpublished. The document is no longer public.').waitFor();

      expect(await status.ariaSnapshot()).toMatchInlineSnapshot(`
        "- term: Status
        - definition: Draft"
      `);
      // The button that was pressed is gone: focus is on what the form says.
      await expect.poll(() => isFocused(said)).toBe(true);
      await done(admin);
    });
  });

  describe('a collection without drafts (ADR 0185)', () => {
    const subscriber = async (name: string): Promise<AdminDocument> =>
      valueOf(
        await client.create(
          'subscribers',
          {
            name,
            email: `${name.split(' ')[0]?.toLowerCase() ?? ''}@example.test`,
            list: 'press',
            greeting: 'Bok',
          },
          { locale: 'hr' },
        ),
      );
    const openSubscriber = async (document: AdminDocument): Promise<AdminPage> => {
      const admin = await open(`/admin/collections/subscribers/${document.id}?locale=hr`);
      await admin.page.getByRole('textbox', { name: /^Name/ }).waitFor();
      return admin;
    };

    test('the form has no status and no button to publish, and "required" is said without "to publish"', async () => {
      const admin = await openSubscriber(await subscriber('Ana Anić'));
      const { page } = admin;

      expect(await page.getByRole('main').ariaSnapshot()).toMatchInlineSnapshot(`
        "- main:
          - heading "Ana Anić" [level=1]
          - link "Back to the list":
            - /url: /admin/collections/subscribers?locale=hr
          - text: Content language
          - combobox "Content language":
            - option "hr" [selected]
            - option "en"
          - status
          - text: Name (required)
          - textbox "Name (required)": Ana Anić
          - text: 8 / 100 E-mail (required)
          - textbox "E-mail (required)": ana@example.test
          - text: For editors only. It is not public. 16 / 200 List (required)
          - combobox "List (required)":
            - option "Not chosen"
            - option "Newsletter"
            - option "Press" [selected]
            - option "Partners"
          - text: Greeting (required)
          - textbox "Greeting (required)": Bok
          - text: 3 / 100 Note
          - textbox "Note"
          - button "Save""
      `);
      expect(await page.getByRole('main').locator('dl').count()).toBe(0);
      expect(await page.getByRole('button', { name: /publish/i }).count()).toBe(0);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('the list has no column for a status', async () => {
      await subscriber('Iva Ivić');
      const admin = await open('/admin/collections/subscribers?locale=hr');
      const { page } = admin;
      await page.getByRole('table').waitFor();

      expect(await page.getByRole('row').first().ariaSnapshot()).toMatchInlineSnapshot(`
        "- row "Title Last changed (Europe/Zagreb)":
          - columnheader "Title"
          - columnheader "Last changed (Europe/Zagreb)""
      `);
      expect(
        await page
          .getByRole('row', { name: /Iva Ivić/ })
          .getByRole('cell')
          .count(),
      ).toBe(1);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('a save that another save got ahead of is decided as for any collection, and nothing of it needs a status', async () => {
      const document = await subscriber('Ema Emić');
      const admin = await openSubscriber(document);
      const { page } = admin;
      valueOf(
        await client.update(
          'subscribers',
          { id: document.id, version: document._version },
          { name: 'Ema Emić Horvat', note: 'Zvala je.' },
          { locale: 'hr' },
        ),
      );

      await page.getByRole('textbox', { name: /^Name/ }).fill('Ema E. Emić');
      await page.getByRole('textbox', { name: /^Greeting/ }).fill('Dobar dan');
      await page.getByRole('button', { name: 'Save' }).click();
      const region = page.getByRole('region', { name: 'Another save changed this document' });
      await region.waitFor();

      expect(await isFocused(region.getByRole('heading', { level: 2 }))).toBe(true);
      expect(await region.ariaSnapshot()).toMatchInlineSnapshot(`
        "- region "Another save changed this document":
          - heading "Another save changed this document" [level=2]
          - paragraph: Nothing is saved yet. This is what changed since you opened the document; confirm to save.
          - alert
          - group "Name":
            - text: Name
            - paragraph: "You and the other save both changed this. Choose which value to keep. It was: Ema Emić"
            - 'radio "Keep mine: Ema E. Emić"'
            - text: "Keep mine: Ema E. Emić"
            - 'radio "Take the other: Ema Emić Horvat"'
            - text: "Take the other: Ema Emić Horvat"
          - heading "Greeting" [level=3]
          - paragraph: Only you changed this. Your value will be saved.
          - term: It was
          - definition: Bok
          - term: Yours
          - definition: Dobar dan
          - heading "Note" [level=3]
          - paragraph: Only the other save changed this. Its value will be kept.
          - term: It was
          - definition: (empty)
          - term: The other
          - definition: Zvala je.
          - button "Save with these values"
          - button "Back to my changes""
      `);
      expect(await page.getByRole('main').locator('dl').filter({ hasText: 'Status' }).count()).toBe(
        0,
      );
      expect(await admin.accessibilityProblems()).toEqual([]);

      await region.getByRole('radio', { name: /^Take the other/ }).focus();
      await page.keyboard.press('Space');
      await region.getByRole('button', { name: 'Save with these values' }).click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();

      expect(await page.getByRole('button', { name: /publish/i }).count()).toBe(0);
      const saved = valueOf(await client.read('subscribers', document.id, { locale: 'hr' }));
      expect(saved).toMatchObject({
        name: 'Ema Emić Horvat',
        greeting: 'Dobar dan',
        note: 'Zvala je.',
        _version: 3,
      });
      expect(saved._status).toBeUndefined();
      await done(admin, [/status of 412/]);
    });
  });

  // A save of such a collection is public at once: there is no publish
  // between the form and a reader. An editor who cannot see the screen has
  // to hear that at the button that does it, so the sentence is what the
  // button is described by, and a reader says it after the name of the button.
  describe('a collection without drafts that is delivered (ADR 0186)', () => {
    const PUBLIC_ON_SAVE =
      'Saving is public at once. This collection has no drafts: everyone can read what you save, except the private fields.';
    const store = async (name: string): Promise<AdminDocument> =>
      valueOf(
        await client.create(
          'stores',
          { name, city: 'Zagreb', hours: 'Pon-pet 8-20', contact: 'voditelj@example.test' },
          { locale: 'hr' },
        ),
      );
    const openStore = async (
      document: AdminDocument,
      options: Parameters<typeof openAdminPage>[1] = {},
    ): Promise<AdminPage> => {
      const admin = await open(`/admin/collections/stores/${document.id}?locale=hr`, options);
      await admin.page.getByRole('textbox').first().waitFor();
      return admin;
    };
    const publicNameOf = async (id: string): Promise<unknown> =>
      ((await server.call(`/api/stores/${id}`)).body.data as Record<string, unknown> | undefined)?.[
        'name'
      ];

    test('the form says that a save is public at once, and the button to save is described by that sentence', async () => {
      const admin = await openStore(await store('Ilica 1'));
      const { page } = admin;
      const save = page.getByRole('button', { name: 'Save' });

      expect(await page.getByRole('main').ariaSnapshot()).toMatchInlineSnapshot(`
        "- main:
          - heading "Ilica 1" [level=1]
          - link "Back to the list":
            - /url: /admin/collections/stores?locale=hr
          - text: Content language
          - combobox "Content language":
            - option "hr" [selected]
            - option "en"
          - status
          - text: Name (required)
          - textbox "Name (required)": Ilica 1
          - text: 7 / 100 City
          - textbox "City": Zagreb
          - text: 6 / 100 Opening hours
          - textbox "Opening hours": Pon-pet 8-20
          - text: 12 / 200 Contact of the manager
          - textbox "Contact of the manager": voditelj@example.test
          - text: For editors only. It is not public. 21 / 200 Briefing for the staff
          - textbox "Briefing for the staff"
          - text: For editors only. It is not public.
          - paragraph: "Saving is public at once. This collection has no drafts: everyone can read what you save, except the private fields."
          - button "Save""
      `);
      expect(await descriptionOf(save)).toBe(PUBLIC_ON_SAVE);
      // One sentence, once: before the button, in the order a reader goes through the form.
      expect(await page.getByText(PUBLIC_ON_SAVE).count()).toBe(1);
      expect(await page.getByRole('main').locator('dl').count()).toBe(0);
      expect(await page.getByRole('button', { name: /publish/i }).count()).toBe(0);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('a save from the form is read through the delivery API at once, and a save that the form refuses is not', async () => {
      const document = await store('Ilica 2');
      const admin = await openStore(document);
      const { page } = admin;
      const name = page.getByRole('textbox', { name: /^Name/ });

      await name.fill('');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('alert').first().waitFor();
      expect(await publicNameOf(document.id)).toBe('Ilica 2');

      await name.fill('Ilica 2a');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();
      expect(await publicNameOf(document.id)).toBe('Ilica 2a');
      // And the sentence is still what the button says after a save.
      expect(await descriptionOf(page.getByRole('button', { name: 'Save' }))).toBe(PUBLIC_ON_SAVE);
      await done(admin);
    });

    test('in Croatian the sentence is Croatian', async () => {
      const admin = await openStore(await store('Ilica 3'), { locale: 'hr-HR' });
      const { page } = admin;

      expect(
        await descriptionOf(page.getByRole('button', { name: 'Spremi' })),
      ).toMatchInlineSnapshot(
        `"Spremanje je odmah javno. Ova kolekcija nema nacrte: ono što spremiš mogu pročitati svi, osim privatnih polja."`,
      );
      // And a private field says of itself, in Croatian, that it is not public.
      expect(
        await descriptionOf(page.getByRole('textbox', { name: 'Kontakt voditelja' })),
      ).toMatchInlineSnapshot(`"Samo za urednike. Nije javno. 21 / 200"`);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await done(admin);
    });

    test('the screen that decides a save another save got ahead of says it at its button too, since that button saves', async () => {
      const document = await store('Ilica 4');
      const admin = await openStore(document);
      const { page } = admin;
      valueOf(
        await client.update(
          'stores',
          { id: document.id, version: document._version },
          { city: 'Split' },
          { locale: 'hr' },
        ),
      );

      await page.getByRole('textbox', { name: /^Name/ }).fill('Ilica 4a');
      await page.getByRole('button', { name: 'Save' }).click();
      const region = page.getByRole('region', { name: 'Another save changed this document' });
      await region.waitFor();
      const confirm = region.getByRole('button', { name: 'Save with these values' });

      expect(await descriptionOf(confirm)).toBe(PUBLIC_ON_SAVE);
      expect(await region.getByText(PUBLIC_ON_SAVE).count()).toBe(1);
      // Nothing is saved, so nothing is public, until that button is pressed.
      expect(await publicNameOf(document.id)).toBe('Ilica 4');
      expect(await admin.accessibilityProblems()).toEqual([]);

      await confirm.click();
      await page.locator('form').getByRole('status').getByText('Saved.').waitFor();
      expect(await publicNameOf(document.id)).toBe('Ilica 4a');
      await done(admin, [/status of 412/]);
    });

    test('a collection without drafts that is not delivered has no such sentence, and neither has one with drafts', async () => {
      const subscriber = valueOf(
        await client.create(
          'subscribers',
          { name: 'Mia Mijić', email: 'mia@example.test', list: 'press', greeting: 'Bok' },
          { locale: 'hr' },
        ),
      );
      for (const path of [
        `/admin/collections/subscribers/${subscriber.id}?locale=hr`,
        `/admin/collections/articles/${(await create('Bez rečenice')).id}?locale=hr`,
      ]) {
        const admin = await open(path);
        const save = admin.page.getByRole('button', { name: 'Save' });
        await save.waitFor();

        expect(await descriptionOf(save)).toBe('');
        expect(await admin.page.getByText(/public at once/).count()).toBe(0);
        await done(admin);
      }
    });
  });

  // An editor of English is refused for Croatian (ADR 0191): a save is
  // asked about the row it leaves, and a localized field is required in
  // the default language. The field on the screen is filled, so what a
  // reader of the screen hears at it has to name the other language.
  describe('a save that leaves a required value missing in another language (ADR 0191)', () => {
    test('the problem is said at the field, which is filled, and names the language; focus goes to the field', async () => {
      const created = valueOf(
        await client.create(
          'subscribers',
          { name: 'Eva Erić', email: 'eva@example.test', list: 'press', greeting: 'Bok' },
          { locale: 'hr' },
        ),
      );
      // As a row written before "required" was turned on.
      await server.installation.asSuperuser(
        `update content.subscribers__locales set greeting = null where _document_id = '${created.id}'`,
      );
      const admin = await open(`/admin/collections/subscribers/${created.id}?locale=en`);
      const { page } = admin;
      const greeting = page.getByRole('textbox', { name: /^Greeting/ });
      await greeting.waitFor();

      await greeting.fill('Hello');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('form').getByRole('alert').first().waitFor();

      expect(await isFocused(greeting)).toBe(true);
      expect(await greeting.getAttribute('aria-invalid')).toBe('true');
      expect(await greeting.inputValue()).toBe('Hello');
      expect(await descriptionOf(greeting)).toMatchInlineSnapshot(
        `"5 / 100 This field must have a value in the content language "hr", and has none there. Choose "hr" as the content language and fill it in."`,
      );
      expect(await page.locator('form').ariaSnapshot()).toMatchInlineSnapshot(`
        "- alert:
          - paragraph: Not saved. See what is wrong at the fields below.
        - text: Name (required)
        - textbox "Name (required)": Eva Erić
        - text: 8 / 100 E-mail (required)
        - textbox "E-mail (required)": eva@example.test
        - text: For editors only. It is not public. 16 / 200 List (required)
        - combobox "List (required)":
          - option "Not chosen"
          - option "Newsletter"
          - option "Press" [selected]
          - option "Partners"
        - text: Greeting (required)
        - textbox "Greeting (required)" [invalid]: Hello
        - text: 5 / 100
        - paragraph: This field must have a value in the content language "hr", and has none there. Choose "hr" as the content language and fill it in.
        - text: Note
        - textbox "Note"
        - button "Save""
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);
      // Nothing of the save was kept: the English row was not written.
      expect(
        await server.installation.asSuperuser(
          `select _locale from content.subscribers__locales where _document_id = '${created.id}'`,
        ),
      ).toEqual([{ _locale: 'hr' }]);
      await done(admin, [/status of 400/]);
    });
  });

  describe('leaving the form with unsaved changes', () => {
    test('asks in a dialog of ours: focus enters, Escape stays, focus returns, and a yes leaves', async () => {
      const admin = await openForm(await create('Sencha'));
      const { page } = admin;
      const back = page.getByRole('link', { name: 'Back to the list' });

      await page.getByRole('textbox', { name: /^Body/ }).fill('Nije spremljeno.');
      await back.click();
      const dialog = page.getByRole('alertdialog', { name: 'Leave without saving?' });
      await dialog.waitFor();

      expect(await isFocused(dialog)).toBe(true);
      expect(await dialog.ariaSnapshot()).toMatchInlineSnapshot(`
        "- alertdialog "Leave without saving?":
          - heading "Leave without saving?" [level=2]
          - paragraph: You have changes that are not saved. If you leave, they are lost.
          - button "Stay"
          - button "Leave without saving""
      `);
      expect(await admin.accessibilityProblems()).toEqual([]);

      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'detached' });
      await expect.poll(() => isFocused(back)).toBe(true);
      expect(page.url()).toMatch(/\/articles\/[0-9a-f-]{36}\?locale=hr$/);
      expect(await page.getByRole('textbox', { name: /^Body/ }).inputValue()).toBe(
        'Nije spremljeno.',
      );

      await back.click();
      await dialog.getByRole('button', { name: 'Leave without saving' }).click();
      await page.getByRole('table').waitFor();
      expect(page.url()).toMatch(/\/articles\?locale=hr$/);
      await done(admin);
    });
  });

  // Content is text on every screen that shows it (ADR 0130, 0140): the
  // list, the form and the screen after a conflict. The browser, not a
  // simulated DOM, is what would run the markup.
  describe('a title that is markup', () => {
    const MARKUP = '<img src="/admin/x" onerror="document.title = \'it ran\'"><b>bold</b>';

    test('is shown as the text it is, in the list, in the form and where a conflict is decided', async () => {
      const document = await create(MARKUP);
      const admin = await open('/admin/collections/articles?locale=hr');
      const { page } = admin;
      const link = page.getByRole('link', { name: MARKUP });
      await link.waitFor();
      expect(await page.locator('main').locator('img, b').count()).toBe(0);

      await link.click();
      const title = page.getByRole('textbox', { name: /^Title/ });
      await title.waitFor();
      expect(await title.inputValue()).toBe(MARKUP);

      valueOf(
        await client.update(
          'articles',
          { id: document.id, version: document._version },
          { title: `${MARKUP}<i>theirs</i>` },
          { locale: 'hr' },
        ),
      );
      await title.fill(`${MARKUP}<i>mine</i>`);
      await page.getByRole('button', { name: 'Save' }).click();
      const region = page.getByRole('region', { name: 'Another save changed this document' });
      await region.waitFor();

      expect(await region.getByRole('radio').count()).toBe(2);
      await region.getByText(`It was: ${MARKUP}`, { exact: false }).waitFor();
      await region.getByText(`Keep mine: ${MARKUP}<i>mine</i>`).first().waitFor();
      await region.getByText(`Take the other: ${MARKUP}<i>theirs</i>`).first().waitFor();
      expect(await page.locator('body').locator('img, b, i').count()).toBe(0);
      expect(await page.title()).toBe('skela cms');
      expect(admin.requests.filter((address) => address.endsWith('/admin/x'))).toEqual([]);
      await done(admin, [/status of 412/]);
    });
  });

  // React Aria writes a style of its own while an overlay is open on iOS,
  // and the policy allows it by its hash (ADR 0130). No test in a simulated
  // DOM, and no other browser test, runs that code.
  // What the admin API requires of a write keeps a page of another origin
  // out only where a route requires it. The unpublish takes no version and
  // no body, so a browser sends it for any page that asks, without asking
  // the server first. The server tells such a request by what the browser
  // says of it (ADR 0198), and this is the browser saying it.
  describe('a page of another origin cannot use the admin API through this browser (ADR 0198)', () => {
    let elsewhere: Server;
    let page: Page;
    const sent: string[] = [];
    // The headers as the browser put them on the wire, by the address of
    // the request. Playwright itself keeps them only for a request whose
    // answer the page was given, so they are read from the browser.
    const addresses = new Map<string, string>();
    const onTheWire = new Map<string, Record<string, string>>();
    const saidOf = (address: string): string | undefined => {
      const said = [...addresses]
        .filter(([, url]) => url === address)
        .map(([id]) => onTheWire.get(id)?.['Sec-Fetch-Site']);
      return said.length === 1 ? said[0] : `${String(said.length)} requests`;
    };

    beforeAll(async () => {
      // Another program on this machine that serves a page: another port, so another origin.
      elsewhere = createServer((_request, response) => {
        response.setHeader('content-type', 'text/html; charset=utf-8');
        response.end('<!doctype html><title>A page of another origin</title>');
      });
      await new Promise<void>((resolve) => {
        elsewhere.listen(0, '127.0.0.1', resolve);
      });
      const context = await browser.newContext();
      page = await context.newPage();
      page.on('request', (request) => sent.push(`${request.method()} ${request.url()}`));
      const session = await context.newCDPSession(page);
      session.on('Network.requestWillBeSent', ({ requestId, request }) => {
        addresses.set(requestId, request.url);
      });
      session.on('Network.requestWillBeSentExtraInfo', ({ requestId, headers }) => {
        onTheWire.set(requestId, headers);
      });
      await session.send('Network.enable');
    });

    afterAll(async () => {
      await page.context().close();
      await new Promise((resolve) => elsewhere.close(resolve));
    });

    const publishedArticle = async (title: string): Promise<AdminDocument> => {
      const created = await create(title);
      return valueOf(
        await client.publish('articles', { id: created.id, version: created._version }),
      );
    };
    const statusOf = async (id: string): Promise<unknown> =>
      valueOf(await client.read('articles', id, { locale: 'hr' }))._status;
    const isPublic = async (id: string): Promise<boolean> =>
      (await server.call(`/api/articles/${id}`)).status === 200;

    test.each([
      // Two ports of one host are one site and two origins.
      ['on another port of this host', 'as a fetch', '127.0.0.1', 'same-site'],
      ['on another port of this host', 'as a form', '127.0.0.1', 'same-site'],
      // The same machine by another name is another site.
      ['under another name of this machine', 'as a fetch', 'localhost', 'cross-site'],
      ['under another name of this machine', 'as a form', 'localhost', 'cross-site'],
    ] as const)(
      'a page %s sends the unpublish %s: it is refused, and the document stays published',
      async (_where, way, host, site) => {
        const document = await publishedArticle(`Oolong ${host} ${way}`);
        const { port } = new URL(server.base);
        const target = `http://${host}:${port}/admin/api/articles/${document.id}/unpublish`;
        const address = elsewhere.address();
        if (address === null || typeof address === 'string') throw new Error('No port.');
        await page.goto(`http://127.0.0.1:${String(address.port)}/`);
        sent.length = 0;

        server.out.clear();

        if (way === 'as a fetch') {
          // The browser hands the page nothing of the answer, whatever it
          // was: a response of this server is for its own origin (ADR
          // 0101). The request was sent all the same, which is the point.
          expect(await postWithoutAsking(page, target)).toBe('nothing');
        } else {
          await submitFormTo(page, target);
        }

        // What the server made of it is in its log: the one request to that route, refused.
        const answers = (): unknown[] =>
          server.out
            .lines()
            .filter((line) => line['route'] === '/admin/api/articles/:id/unpublish')
            .map((line) => line['status']);
        await expect.poll(answers).toEqual([403]);
        // The browser sent it without asking first, and said where it came from.
        expect(sent.filter((line) => line.endsWith(target))).toEqual([`POST ${target}`]);
        expect(saidOf(target)).toBe(site);
        expect(await statusOf(document.id)).toBe('published');
        expect(await isPublic(document.id)).toBe(true);
      },
    );

    test('the admin itself is the same origin to the browser, and its unpublish runs', async () => {
      const document = await publishedArticle('Oolong iz admina');
      const admin = await openForm(document);
      const answered = admin.page.waitForResponse((response) =>
        response.url().includes('/unpublish'),
      );

      await admin.page.locator('form').getByRole('button', { name: 'Unpublish' }).click();
      await admin.page.getByRole('alertdialog').getByRole('button', { name: 'Unpublish' }).click();
      const response = await answered;

      const headers = await response.request().allHeaders();
      expect(headers['sec-fetch-site']).toBe('same-origin');
      expect(headers['origin']).toBe(server.base);
      expect(response.status()).toBe(200);
      expect(await statusOf(document.id)).toBe('draft');
      expect(await isPublic(document.id)).toBe(false);
      await admin.close();
    });
  });

  describe('the style React Aria writes on iOS', () => {
    const leave = async (admin: AdminPage): Promise<void> => {
      await admin.page.getByRole('textbox', { name: /^Body/ }).fill('Nije spremljeno.');
      await admin.page.getByRole('link', { name: 'Back to the list' }).click();
      await admin.page.getByRole('alertdialog').waitFor();
    };

    test('is written while the dialog is open, and the policy lets it through', async () => {
      const admin = await openForm(await create('Matcha'), { ...devices['iPhone 15'] }, true);
      await leave(admin);

      expect(await writtenStyles(admin.page)).toEqual([
        '@layer { * { overscroll-behavior: contain; } }',
        '@layer { [data-react-aria-pressable] { touch-action: pan-x pan-y pinch-zoom; } }',
      ]);
      expect(await admin.accessibilityProblems()).toEqual([]);
      await admin.page.getByRole('button', { name: 'Stay' }).tap();
      await admin.page.getByRole('alertdialog').waitFor({ state: 'detached' });
      await done(admin);
    });

    // Without this the test above could pass while proving nothing.
    test('is not written on an emulated iPhone alone: the test above needs what it overrides', async () => {
      const admin = await openForm(await create('Genmaicha'), { ...devices['iPhone 15'] }, false);
      await leave(admin);

      expect(await writtenStyles(admin.page)).toEqual([
        '@layer { [data-react-aria-pressable] { touch-action: pan-x pan-y pinch-zoom; } }',
      ]);
      await done(admin);
    });
  });
});
