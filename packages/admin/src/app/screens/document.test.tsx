// @vitest-environment jsdom
import type { AdminClient, AdminDocument, ProjectDescription } from '@skelacms/sdk';
import { SdkError } from '@skelacms/sdk';
import {
  createBrowserHistory,
  createMemoryHistory,
  type RouterHistory,
} from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { App } from '../app.tsx';
import { createQueryClient } from '../data/query-client.ts';
import { PREFERENCES_KEY } from '../storage/preferences.ts';
import { en } from '../texts/en.ts';
import { hr } from '../texts/hr.ts';
import { FIELDS, formatList } from '../texts/texts.ts';

// The form of a document, as an editor meets it (plan repository, ADR
// 0058, 0097, 0135, 0136, 0137, 0139): the whole application over a client
// that answers from memory.

const text = {
  localized: true,
  private: false,
  hasDefault: false,
  filterable: true,
  sortable: false,
} as const;

const PROJECT: ProjectDescription = {
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  timeZone: 'Europe/Zagreb',
  collections: [
    {
      name: 'articles',
      labels: {
        singular: { en: 'Article', hr: 'Članak' },
        plural: { en: 'Articles', hr: 'Članci' },
      },
      drafts: true,
      delivery: false,
      titleField: 'title',
      fields: [
        {
          ...text,
          name: 'title',
          type: 'text',
          label: { en: 'Title', hr: 'Naslov' },
          required: 'always',
          maxLength: 120,
        },
        {
          ...text,
          name: 'slug',
          type: 'slug',
          label: { en: 'Slug' },
          required: true,
          maxLength: 200,
          from: 'title',
        },
        {
          ...text,
          name: 'body',
          type: 'text',
          label: { en: 'Body' },
          required: false,
          multiline: true,
        },
        {
          ...text,
          name: 'internalNotes',
          type: 'text',
          label: { en: 'Internal notes' },
          required: false,
          localized: false,
          private: true,
          hasDefault: false,
          maxLength: 200,
        },
        {
          ...text,
          name: 'category',
          type: 'enum',
          label: { en: 'Category' },
          required: false,
          localized: false,
          options: [
            { value: 'news', label: { en: 'News', hr: 'Vijesti' } },
            { value: 'guide', label: { en: 'Guide' } },
          ],
        },
        {
          ...text,
          name: 'publishedOn',
          type: 'date',
          label: { en: 'Published on' },
          required: false,
          localized: false,
        },
      ],
    },
  ],
};

const ID = '018f4e9a-0000-7000-8000-000000000001';
const PATH = `/admin/collections/articles/${ID}`;

const TEA: AdminDocument = {
  id: ID,
  _version: 3,
  _createdAt: '2026-12-01T08:00:00.000Z',
  _updatedAt: '2026-12-11T09:30:00.000Z',
  _status: 'draft',
  _publishedAt: null,
  title: 'Zeleni čaj',
  slug: 'zeleni-caj',
  body: 'Lišće.',
  category: 'news',
  publishedOn: '2026-12-24',
};

type Update = AdminClient['update'];
type Create = AdminClient['create'];
type Read = AdminClient['read'];
type Publish = AdminClient['publish'];
type Unpublish = AdminClient['unpublish'];

const ok = (value: AdminDocument) => Promise.resolve({ ok: true as const, value });
const never = () => Promise.reject(new Error('This test does not call this.'));

function open(
  address: string,
  calls: {
    read?: Read;
    update?: Update;
    create?: Create;
    publish?: Publish;
    unpublish?: Unpublish;
  } = {},
  project: ProjectDescription = PROJECT,
): { history: RouterHistory } {
  const history = createMemoryHistory({ initialEntries: [address] });
  const client: AdminClient = {
    collections: () => Promise.resolve(project),
    list: () => Promise.resolve({ ok: true, value: { documents: [] } }),
    read: calls.read ?? (() => ok(TEA)),
    create: calls.create ?? never,
    update: calls.update ?? never,
    publish: calls.publish ?? never,
    unpublish: calls.unpublish ?? never,
  };
  render(<App client={client} queryClient={createQueryClient()} history={history} />);
  return { history };
}

const address = (history: RouterHistory): string =>
  history.location.pathname + history.location.search;

const field = (name: string | RegExp) => screen.findByRole<HTMLInputElement>('textbox', { name });
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }));

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"en"}');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the form of a document', () => {
  test('has a field for each field of the description, with the values of the document in the locale of the URL', async () => {
    const read = vi.fn<Read>(() => ok(TEA));
    open(`${PATH}?locale=en`, { read });

    expect((await field(/^Title/)).value).toBe('Zeleni čaj');
    expect((await field(/^Slug/)).value).toBe('zeleni-caj');
    const body = await field(/^Body/);
    expect(body.tagName).toBe('TEXTAREA');
    expect(body.value).toBe('Lišće.');
    expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' }).value).toBe(
      'news',
    );
    expect(screen.getByRole('group', { name: 'Published on' }).textContent).toMatch(/24/);
    expect(screen.getByRole('heading', { level: 1, name: 'Zeleni čaj' })).toBeDefined();
    expect(read).toHaveBeenCalledWith('articles', ID, expect.objectContaining({ locale: 'en' }));
    expect(read).toHaveBeenCalledTimes(1);
  });

  // WCAG 3.1.2: the interface is English here, the content Croatian.
  test('says the language of what is content: a localized text and the title, never a field that is the same in every locale', async () => {
    open(`${PATH}?locale=hr`, { read: vi.fn<Read>(() => ok(TEA)) });

    expect((await field(/^Title/)).getAttribute('lang')).toBe('hr');
    expect((await field(/^Body/)).getAttribute('lang')).toBe('hr');
    expect((await field(/^Internal notes/)).hasAttribute('lang')).toBe(false);
    expect((await field(/^Slug/)).hasAttribute('lang')).toBe(false);
    expect(screen.getByRole('heading', { level: 1, name: 'Zeleni čaj' }).getAttribute('lang')).toBe(
      'hr',
    );
    expect(document.documentElement.lang).not.toBe('hr');
  });

  test('says in words which field is required on every save and which only to publish, and counts the length', async () => {
    open(PATH);

    // The library that computes the name in tests drops the space before the mark.
    expect(await field(/^Title\s*\(required\)$/)).toBeDefined();
    expect(await field(/^Slug\s*\(required to publish\)$/)).toBeDefined();
    expect(await field('Body')).toBeDefined();
    expect(screen.getByText('10 / 120')).toBeDefined();
  });

  test('says of a private field that it is for the editors only', async () => {
    open(PATH);

    expect(
      await screen.findByRole('textbox', {
        name: 'Internal notes',
        description: 'For editors only. It is never published. 0 / 200',
      }),
    ).toBeDefined();
  });

  test('a document without a value in a field shows the field empty, and a choice that says none is made', async () => {
    open(PATH, { read: () => ok({ ...TEA, body: null, category: null, publishedOn: null }) });

    expect((await field('Body')).value).toBe('');
    const category = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Category' });
    expect(category.value).toBe('');
    expect(category.selectedOptions[0]?.textContent).toBe('Not chosen');
  });

  test('what is no id of a document is not asked for', async () => {
    const read = vi.fn<Read>(() => ok(TEA));
    open('/admin/collections/articles/not-an-id', { read });

    expect(
      await screen.findByRole('heading', {
        name: 'This document does not exist, or no longer does.',
      }),
    ).toBeDefined();
    expect(read).not.toHaveBeenCalled();
  });

  test('a document the server does not have is said', async () => {
    open(PATH, { read: () => Promise.resolve({ ok: false, code: 'NOT_FOUND' }) });

    expect(
      await screen.findByRole('heading', {
        name: 'This document does not exist, or no longer does.',
      }),
    ).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('a locale the project does not have is replaced in the URL, in place', async () => {
    const read = vi.fn<Read>(() => ok(TEA));
    const { history } = open(`${PATH}?locale=de&x=1`, { read });

    await field(/^Title/);

    await waitFor(() => {
      expect(address(history)).toBe(`${PATH}?locale=hr`);
    });
    expect(history.length).toBe(1);
    expect(read.mock.calls.every(([, , options]) => options?.locale === 'hr')).toBe(true);
  });
});

describe('a save (ADR 0058, 0097, 0135)', () => {
  test('sends only what was changed, with the version the form was loaded with, and an emptied field as null', async () => {
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4, title: 'Crni čaj', body: null }));
    open(`${PATH}?locale=hr`, { update });

    const title = await field(/^Title/);
    await userEvent.clear(title);
    await userEvent.type(title, 'Crni čaj');
    await userEvent.clear(await field('Body'));
    await save();

    expect(await screen.findByText('Saved.')).toBeDefined();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith(
      'articles',
      { id: ID, version: 3 },
      { title: 'Crni čaj', body: null },
      { locale: 'hr' },
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Crni čaj' })).toBeDefined();
  });

  test('the next save is based on the version the last one returned', async () => {
    const update = vi.fn<Update>((_collection, target) =>
      ok({ ...TEA, _version: target.version + 1, body: 'x' }),
    );
    open(PATH, { update });

    await userEvent.type(await field('Body'), ' Više.');
    await save();
    await screen.findByText('Saved.');
    await userEvent.type(await field('Body'), 'y');
    await save();

    await waitFor(() => {
      expect(update).toHaveBeenCalledTimes(2);
    });
    expect(update.mock.calls[1]?.[1]).toEqual({ id: ID, version: 4 });
    expect(update.mock.calls[1]?.[2]).toEqual({ body: 'xy' });
  });

  test('a choice and a date are sent as the texts the API takes', async () => {
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4 }));
    open(PATH, { update });

    await field(/^Title/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Category' }), 'Guide');
    await userEvent.click(screen.getByRole('spinbutton', { name: /^day/i }));
    await userEvent.keyboard('31');
    await save();

    await screen.findByText('Saved.');
    expect(update.mock.calls[0]?.[2]).toEqual({ category: 'guide', publishedOn: '2026-12-31' });
  });

  // What the editor sees is what is sent (ADR 0136): a date with a gap is
  // no date, and the server says so.
  test('a date with only some parts typed is sent as the text it is, never as the date before it', async () => {
    const update = vi.fn<Update>(() =>
      Promise.resolve({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [{ field: 'publishedOn', rule: 'format', message: 's' }],
      }),
    );
    open(PATH, { update });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('spinbutton', { name: /^day/i }));
    await userEvent.keyboard('{Backspace}{Backspace}');
    await save();

    expect(await screen.findByText('This is not a date of the calendar.')).toBeDefined();
    expect(update.mock.calls[0]?.[2]).toEqual({ publishedOn: '2026-12-' });
    expect(screen.getAllByRole('spinbutton').map((part) => part.textContent)).toEqual([
      '12',
      'dd',
      '2026',
    ]);
  });

  test('with nothing changed, nothing is sent, and the form says so', async () => {
    const update = vi.fn<Update>(never);
    open(PATH, { update });

    await field(/^Title/);
    await save();

    expect(await screen.findByText('There is nothing to save: nothing was changed.')).toBeDefined();
    expect(update).not.toHaveBeenCalled();
  });

  test('a save that fails on the way is said, is not repeated by itself, and nothing typed is lost', async () => {
    const update = vi.fn<Update>(() => Promise.reject(new SdkError('network', {})));
    open(PATH, { update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();

    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be saved/);
    expect(update).toHaveBeenCalledTimes(1);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
  });
});

describe('the problems of a refused save (ADR 0136, 0139)', () => {
  const refused = (
    problems: { field?: string; path?: string; locale?: string; rule: string; message: string }[],
  ) => vi.fn<Update>(() => Promise.resolve({ ok: false, code: 'VALIDATION_FAILED', problems }));

  test('each is shown at its field, in a sentence chosen by the rule, and focus goes to the first', async () => {
    const update = refused([
      { field: 'slug', locale: 'hr', rule: 'format', message: 'SERVER SAYS A' },
      { field: 'title', locale: 'hr', rule: 'maxLength', message: 'SERVER SAYS B' },
    ]);
    open(PATH, { update });

    await userEvent.type(await field(/^Slug/), ' X');
    await save();

    const title = await screen.findByRole('textbox', {
      name: /^Title/,
      description: /longer than the field allows/,
    });
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect(
      screen.getByText(
        'A slug has lowercase letters, digits and single hyphens between them, and nothing else.',
      ),
    ).toBeDefined();
    expect(screen.queryByText(/SERVER SAYS/)).toBeNull();
    expect(screen.getByRole('alert').textContent).toMatch(/Not saved\. See what is wrong/);
    // The first field of the form with a problem, not the first problem of the answer.
    expect(document.activeElement).toBe(title);
    // What was typed stays.
    expect((await field(/^Slug/)).value).toBe('zeleni-caj X');
  });

  test('the sentences are in the language of the interface', async () => {
    localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"hr"}');
    open(PATH, {
      update: refused([{ field: 'title', locale: 'hr', rule: 'maxLength', message: 'SERVER' }]),
    });

    await userEvent.type(await field(/^Naslov/), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Spremi' }));

    expect(await screen.findByText('Ovo je dulje nego što polje dopušta.')).toBeDefined();
  });

  test('a slug that could not be generated: the sentence names the field it is made from, by its label', async () => {
    open(PATH, {
      update: refused([{ field: 'slug', locale: 'hr', rule: 'generated', message: 'SERVER' }]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    expect(
      await screen.findByText('No slug could be made from the field "Title". Type one.'),
    ).toBeDefined();
    expect(screen.queryByText(/SERVER|\{source\}/)).toBeNull();
  });

  test('in Croatian, with the Croatian label of the source', async () => {
    localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"hr"}');
    open(PATH, {
      update: refused([{ field: 'slug', locale: 'hr', rule: 'generated', message: 'SERVER' }]),
    });

    await userEvent.type(await field(/^Naslov/), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Spremi' }));

    expect(
      await screen.findByText('Iz polja „Naslov” nije se mogao napraviti slug. Upiši ga.'),
    ).toBeDefined();
  });

  test('the same rule at a field that is made from no other, or at no field, is said in the words of the server, never with an empty place', async () => {
    open(PATH, {
      update: refused([
        { field: 'title', locale: 'hr', rule: 'generated', message: 'Words of the server A.' },
        { rule: 'generated', message: 'Words of the server B.' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    expect(await screen.findByText('Words of the server A.')).toBeDefined();
    expect(screen.getByText('Words of the server B.')).toBeDefined();
    expect(screen.queryByText(/\{source\}/)).toBeNull();
  });

  test('a rule the admin has no sentence for is shown in the words of the server', async () => {
    open(PATH, {
      update: refused([{ field: 'title', rule: 'ruleOfNextYear', message: 'The title is odd.' }]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    expect(await screen.findByText('The title is odd.')).toBeDefined();
  });

  test('a rule named like a member of every object is no sentence of ours', async () => {
    open(PATH, {
      update: refused([{ field: 'title', rule: 'constructor', message: 'Odd rule.' }]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    expect(await screen.findByText('Odd rule.')).toBeDefined();
  });

  // An editor of English is refused for Croatian (ADR 0191): the title on
  // the screen is filled, so the sentence at it says where the value is
  // missing. The words of the server are not shown.
  test('a value that is missing in another language is said at its field, with the language named, and focus goes to the field', async () => {
    const update = refused([
      { field: 'title', locale: 'hr', rule: 'required', message: 'SERVER SAYS' },
    ]);
    open(`${PATH}?locale=en`, { update });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const title = await screen.findByRole('textbox', {
      name: /^Title/,
      description:
        /This field must have a value in the content language "hr", and has none there\. Choose "hr" as the content language and fill it in\./,
    });
    expect(title.getAttribute('aria-invalid')).toBe('true');
    expect((title as HTMLInputElement).value).not.toBe('');
    expect(document.activeElement).toBe(title);
    expect(screen.queryByText(/SERVER SAYS/)).toBeNull();
    expect(screen.queryByText(/Outside the fields of this form/)).toBeNull();
  });

  test('in Croatian the same', async () => {
    localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"hr"}');
    const update = refused([{ field: 'title', locale: 'hr', rule: 'required', message: 'm' }]);
    open(`${PATH}?locale=en`, { update });

    await userEvent.type(await field(/^Naslov/), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Spremi' }));

    await screen.findByRole('textbox', {
      name: /^Naslov/,
      description: /mora imati vrijednost na jeziku sadržaja „hr”, a ondje je nema\./,
    });
  });

  test('a problem of a field the form does not show, of another locale, or of no field is shown at the top, never dropped', async () => {
    open(PATH, {
      update: refused([
        { field: 'ghost', rule: 'unknownField', message: 'm1' },
        { field: 'title', locale: 'en', rule: 'maxLength', message: 'm2' },
        { rule: 'notAnObject', message: 'm3' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(
      /Not saved\. See what is wrong[\s\S]*Outside the fields of this form:/,
    );
    expect(alert.textContent).toMatch(/ghost: The server does not know this field\./);
    expect(alert.textContent).toMatch(/title: \(en\) This is longer than the field allows\./);
    expect(alert.textContent).toMatch(/The server could not read what was sent\./);
    expect(document.activeElement).toBe(alert);
  });

  test('a refusal of the whole body for a key or a depth is said in a sentence of ours, at the top (ADR 0179)', async () => {
    open(PATH, {
      update: refused([
        {
          path: 'body',
          rule: 'forbiddenKey',
          message: 'The body holds a key that is never accepted.',
        },
        { path: 'body', rule: 'depth', message: 'The body nests more than 32 levels deep.' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(en.problems.bodyForbiddenKey);
    expect(alert.textContent).toContain(en.problems.bodyDepth);
    expect(alert.textContent).not.toContain('The body holds');
    expect(alert.textContent).not.toContain('32 levels');
    expect(document.activeElement).toBe(alert);
  });

  test('the same rules at another place, and another rule at the body, keep the words they had', async () => {
    open(PATH, {
      update: refused([
        // A key of the document itself that is never a field.
        { field: 'constructor', rule: 'forbiddenKey', message: 'm1' },
        { path: 'body', rule: 'json', message: 'The body is not JSON.' },
        { path: 'body', rule: 'number', message: 'A number in the body.' },
        { path: 'query.filter', rule: 'forbiddenKey', message: 'The filter holds a key.' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(en.problems.forbiddenKey);
    expect(alert.textContent).toContain('The body is not JSON.');
    expect(alert.textContent).toContain('A number in the body.');
    expect(alert.textContent).not.toContain(en.problems.bodyForbiddenKey);
    expect(alert.textContent).not.toContain(en.problems.bodyDepth);
  });

  test('a value another document has is said at its field', async () => {
    const update = vi.fn<Update>(() =>
      Promise.resolve({ ok: false, code: 'UNIQUE_VIOLATION', field: 'slug', locale: 'hr' }),
    );
    open(PATH, { update });

    await userEvent.type(await field(/^Slug/), '-2');
    await save();

    expect(
      await screen.findByRole('textbox', {
        name: /^Slug/,
        description: /Another document already has this value\./,
      }),
    ).toBeDefined();
  });

  test('values another document has together are said at each of their fields', async () => {
    const update = vi.fn<Update>(() =>
      Promise.resolve({ ok: false, code: 'UNIQUE_VIOLATION', fields: ['slug', 'title'] }),
    );
    open(PATH, { update });

    await userEvent.type(await field(/^Slug/), '-2');
    await save();

    // At each field the sentence names both, by their labels.
    for (const name of [/^Slug/, /^Title/]) {
      expect(
        await screen.findByRole('textbox', {
          name,
          description:
            /Another document already has the same values in the fields Slug and Title\./,
        }),
      ).toBeDefined();
    }
  });

  test('the list of the fields is written as the language of the interface writes one', () => {
    expect(formatList('en', ['Supplier', 'SKU'])).toBe('Supplier and SKU');
    expect(formatList('hr', ['Dobavljač', 'SKU'])).toBe('Dobavljač i SKU');
    expect(formatList('hr', ['Dobavljač', 'SKU', 'Dan'])).toBe('Dobavljač, SKU i Dan');
    expect(
      hr.valuesTakenTogether.replace(FIELDS, () => formatList('hr', ['Dobavljač', 'SKU'])),
    ).toBe('Drugi dokument već ima iste vrijednosti u poljima Dobavljač i SKU.');
  });

  test('a problem at a choice and at a date is tied to its control', async () => {
    open(PATH, {
      update: refused([
        { field: 'category', rule: 'option', message: 's' },
        { field: 'publishedOn', rule: 'format', message: 's' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const category = await screen.findByRole('combobox', {
      name: 'Category',
      description: 'This is not one of the choices of the field.',
    });
    expect(category.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText('This is not a date of the calendar.')).toBeDefined();
  });

  test('the problems of one answer are gone after a save that passes', async () => {
    const update = vi
      .fn<Update>()
      .mockResolvedValueOnce({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [{ field: 'title', rule: 'maxLength', message: 's' }],
      })
      .mockResolvedValueOnce({ ok: true, value: { ...TEA, _version: 4, title: 'Zeleni čaj!' } });
    open(PATH, { update });

    await userEvent.type(await field(/^Title/), '!');
    await save();
    await screen.findByText('This is longer than the field allows.');
    await save();

    await screen.findByText('Saved.');
    expect(screen.queryByText('This is longer than the field allows.')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

// The sentence under a json field that is not private says how its whole
// value reaches the public, which the collection decides (ADR 0151, 0186).
describe('a json field says who reads all of it, by the collection', () => {
  const [articles] = PROJECT.collections;
  if (articles === undefined) throw new Error('The project of this test has a collection.');
  const HINT =
    'JSON: an object in { } or a list in [ ]. After a save the keys may come back in another order.';
  const projectOf = (kind: { drafts: boolean; delivery: boolean }): ProjectDescription => ({
    ...PROJECT,
    collections: [
      {
        ...articles,
        ...kind,
        fields: [
          ...articles.fields.filter((one) => one.name === 'title'),
          {
            ...text,
            name: 'payload',
            type: 'json',
            label: { en: 'Payload' },
            required: false,
            localized: false,
          },
        ],
      },
    ],
  });
  const stored = (): ReturnType<Read> =>
    ok({
      id: ID,
      _version: 3,
      _createdAt: TEA._createdAt,
      _updatedAt: TEA._updatedAt,
      title: 'Zeleni čaj',
    });

  test.each([
    [
      'with drafts: that it is published',
      { drafts: true, delivery: false },
      `Everything typed here is published, all of it. ${HINT}`,
    ],
    [
      'without drafts and delivered: that it is public as soon as it is saved',
      { drafts: false, delivery: true },
      `Everything you write here is public as soon as you save, in full. ${HINT}`,
    ],
    [
      'without drafts and not delivered: nothing but the hint on the shape',
      { drafts: false, delivery: false },
      HINT,
    ],
  ])('%s', async (_name, kind, description) => {
    open(PATH, { read: stored }, projectOf(kind));

    expect(await screen.findByRole('textbox', { name: 'Payload', description })).toBeDefined();
  });
});

describe('the problems of a value of several inputs (ADR 0170, 0172)', () => {
  // A collection with money in three currencies: an amount and a choice of currency.
  const [articles] = PROJECT.collections;
  if (articles === undefined) throw new Error('The project of this test has a collection.');
  const withFee: ProjectDescription = {
    ...PROJECT,
    collections: [
      {
        ...articles,
        fields: [
          ...articles.fields.filter((one) => one.name === 'title'),
          {
            ...text,
            name: 'fee',
            type: 'money',
            label: { en: 'Fee' },
            required: false,
            localized: false,
            currencies: [
              { code: 'EUR', decimals: 2 },
              { code: 'JPY', decimals: 0 },
            ],
          },
        ],
      },
    ],
  };
  const PAID: AdminDocument = { ...TEA, fee: { amount: '500', currency: 'EUR' } };
  const refused = (
    problems: {
      field: string;
      fieldPath: [string, ...(string | number)[]];
      rule: string;
      message: string;
    }[],
  ) => vi.fn<Update>(() => Promise.resolve({ ok: false, code: 'VALIDATION_FAILED', problems }));
  const openPaid = (update: Update) => open(PATH, { read: () => ok(PAID), update }, withFee);
  const amount = () => screen.findByRole<HTMLInputElement>('textbox', { name: 'Amount' });
  const describedBy = (element: HTMLElement): string =>
    (element.getAttribute('aria-describedby') ?? '')
      .split(' ')
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' | ');

  test('a problem of the amount is said at the amount, and focus goes there', async () => {
    openPaid(refused([{ field: 'fee', fieldPath: ['fee', 'amount'], rule: 'max', message: 's' }]));

    await userEvent.clear(await amount());
    await userEvent.type(await amount(), '6');
    await save();

    await screen.findByRole('alert');
    expect((await amount()).getAttribute('aria-invalid')).toBe('true');
    expect(describedBy(await amount())).toContain(en.problems.max);
    expect(
      screen.getByRole('combobox', { name: 'Currency' }).getAttribute('aria-invalid'),
    ).toBeNull();
    expect(document.activeElement).toBe(await amount());
  });

  test('a problem of the currency is said at the choice of currency, and focus goes there', async () => {
    openPaid(
      refused([{ field: 'fee', fieldPath: ['fee', 'currency'], rule: 'option', message: 's' }]),
    );

    await userEvent.clear(await amount());
    await userEvent.type(await amount(), '6');
    await save();

    const currency = await screen.findByRole('combobox', {
      name: 'Currency',
      description: en.problems.option,
    });
    expect(currency.getAttribute('aria-invalid')).toBe('true');
    expect((await amount()).getAttribute('aria-invalid')).toBeNull();
    expect(document.activeElement).toBe(currency);
  });

  test('a problem of the whole value is said at the group, and focus goes to its first input, which reads it', async () => {
    openPaid(refused([{ field: 'fee', fieldPath: ['fee'], rule: 'unknownMember', message: 's' }]));

    await userEvent.clear(await amount());
    await userEvent.type(await amount(), '6');
    await save();

    await screen.findByRole('alert');
    const group = screen.getByRole('group', { name: 'Fee' });
    expect(describedBy(group)).toContain(en.problems.unknownMember);
    expect(describedBy(await amount())).toContain(en.problems.unknownMember);
    expect((await amount()).getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(await amount());
    expect(screen.getAllByText(en.problems.unknownMember)).toHaveLength(1);
  });

  test('what the browser itself stops is said at the amount, and nothing is sent', async () => {
    const update = vi.fn<Update>(never);
    openPaid(update);

    // English: the comma is the other sign.
    await userEvent.type(await amount(), ',5');
    await save();

    await screen.findByRole('alert');
    expect(describedBy(await amount())).toContain(en.problems.formatDecimal);
    expect(document.activeElement).toBe(await amount());
    expect(update).not.toHaveBeenCalled();
  });
});

describe('the one thing the browser stops (ADR 0136)', () => {
  test('an emptied field that is required on every save, in the default locale: nothing is sent', async () => {
    const update = vi.fn<Update>(never);
    open(`${PATH}?locale=hr`, { update });

    await userEvent.clear(await field(/^Title/));
    await save();

    const title = await screen.findByRole('textbox', {
      name: /^Title/,
      description: /This field must have a value\./,
    });
    expect(update).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(title);
  });

  test('in another locale the same save is sent: there the server judges', async () => {
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4, title: null }));
    open(`${PATH}?locale=en`, { update });

    await userEvent.clear(await field(/^Title/));
    await save();

    await screen.findByText('Saved.');
    expect(update.mock.calls[0]?.[2]).toEqual({ title: null });
  });

  test('nothing else is stopped: a text above the length of its field is sent', async () => {
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4 }));
    open(PATH, { update });

    await userEvent.click(await field(/^Title/));
    await userEvent.paste('x'.repeat(130));
    expect(screen.getByText('140 / 120')).toBeDefined();
    await save();

    await waitFor(() => {
      expect(update).toHaveBeenCalledTimes(1);
    });
    expect(update.mock.calls[0]?.[2]).toEqual({ title: `Zeleni čaj${'x'.repeat(130)}` });
  });
});

describe('a new document', () => {
  const NEW = '/admin/collections/articles/new';

  test('is created with what was typed, in the locale of the form, and the form moves to the address of the document, in place', async () => {
    const create = vi.fn<Create>(() => ok({ ...TEA, _version: 1, title: 'Kava', slug: 'kava' }));
    const read = vi.fn<Read>(() => ok({ ...TEA, _version: 1, title: 'Kava', slug: 'kava' }));
    const { history } = open(`${NEW}?locale=hr`, { create, read });

    expect(await screen.findByRole('heading', { level: 1, name: 'New document' })).toBeDefined();
    await userEvent.type(await field(/^Title/), 'Kava');
    await save();

    await waitFor(() => {
      expect(address(history)).toBe(`${PATH}?locale=hr`);
    });
    expect(history.length).toBe(1);
    expect(create).toHaveBeenCalledWith('articles', { title: 'Kava' }, { locale: 'hr' });
    expect(await screen.findByRole('heading', { level: 1, name: 'Kava' })).toBeDefined();
    expect(read).toHaveBeenCalledTimes(1);
  });

  test('an empty form is not sent when a field the server requires has no default: the description says so (ADR 0153)', async () => {
    const create = vi.fn<Create>();
    open(NEW, { create });

    await field(/^Title/);
    await save();

    expect(await screen.findByText('This field must have a value.')).toBeDefined();
    expect(create).not.toHaveBeenCalled();
  });

  test('the list has a link to it, and each title of the list is a link to its form, both with the locale', async () => {
    const history = createMemoryHistory({
      initialEntries: ['/admin/collections/articles?locale=en'],
    });
    const client: AdminClient = {
      collections: () => Promise.resolve(PROJECT),
      list: () => Promise.resolve({ ok: true, value: { documents: [TEA] } }),
      read: () => ok(TEA),
      create: never,
      update: never,
      publish: never,
      unpublish: never,
    };
    render(<App client={client} queryClient={createQueryClient()} history={history} />);

    const title = await screen.findByRole('link', { name: 'Zeleni čaj' });
    expect(title.getAttribute('href')).toBe(`${PATH}?locale=en`);
    expect(screen.getByRole('link', { name: 'New document' }).getAttribute('href')).toBe(
      '/admin/collections/articles/new?locale=en',
    );
  });
});

describe('unsaved changes (ADR 0137)', () => {
  test('leaving the form asks first, and staying keeps what was typed', async () => {
    const { history } = open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    expect(dialog.getAttribute('aria-describedby')).not.toBeNull();
    expect(within(dialog).getByText(/^You have changes that are not saved\./)).toBeDefined();
    // Focus enters the dialog: a reader says the question and its sentence.
    expect(document.activeElement).toBe(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stay' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(history.location.pathname).toBe(PATH);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
    // And returns to what was pressed.
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to the list' }));
    });
  });

  test('Escape is the answer that stays, and focus returns to what was pressed', async () => {
    const { history } = open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));
    await screen.findByRole('alertdialog', { name: 'Leave without saving?' });
    await userEvent.keyboard('{Escape}');

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(history.location.pathname).toBe(PATH);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Back to the list' }));
    });
    // The question was answered, not switched off: it is asked again.
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));
    expect(await screen.findByRole('alertdialog')).toBeDefined();
  });

  test('while the question is open, the page behind it cannot be reached', async () => {
    open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));
    const dialog = await screen.findByRole('alertdialog');

    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
    // Tab stays among the two answers.
    await userEvent.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
    await userEvent.tab();
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  test('confirming leaves', async () => {
    const { history } = open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Leave without saving' }));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/admin/collections/articles');
    });
  });

  test('changing the locale of the content is leaving too', async () => {
    const { history } = open(`${PATH}?locale=hr`);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Content language' }), 'en');

    expect(await screen.findByRole('alertdialog', { name: 'Leave without saving?' })).toBeDefined();
    expect(address(history)).toBe(`${PATH}?locale=hr`);
    await userEvent.click(screen.getByRole('button', { name: 'Leave without saving' }));
    await waitFor(() => {
      expect(address(history)).toBe(`${PATH}?locale=en`);
    });
  });

  test('with nothing changed, and after a save, nobody is asked', async () => {
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4, body: 'Lišće.!' }));
    const { history } = open(PATH, { update });

    await userEvent.type(await field('Body'), '!');
    await save();
    await screen.findByText('Saved.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/admin/collections/articles');
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  // Only the history of a browser listens for the exit of the browser.
  test('the browser is told to ask at its own exit only while there are changes', async () => {
    window.history.replaceState(null, '', PATH);
    const history = createBrowserHistory();
    const client: AdminClient = {
      collections: () => Promise.resolve(PROJECT),
      list: () => Promise.resolve({ ok: true, value: { documents: [] } }),
      read: () => ok(TEA),
      create: never,
      update: never,
      publish: never,
      unpublish: never,
    };
    render(<App client={client} queryClient={createQueryClient()} history={history} />);
    const leave = (): boolean => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    await field('Body');
    expect(leave()).toBe(false);
    await userEvent.type(await field('Body'), '!');
    expect(leave()).toBe(true);
  });

  test('after a document was read, edited, refused and saved, the store holds the preferences and nothing else', async () => {
    const update = vi
      .fn<Update>()
      .mockResolvedValueOnce({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [{ field: 'title', rule: 'maxLength', message: 's' }],
      })
      .mockResolvedValueOnce({ ok: true, value: { ...TEA, _version: 4 } });
    open(PATH, { update });

    await userEvent.type(await field('Body'), ' Tajna.');
    await save();
    await screen.findByRole('alert');
    await save();
    await screen.findByText('Saved.');

    expect(Object.keys(localStorage)).toEqual([PREFERENCES_KEY]);
    expect(localStorage.getItem(PREFERENCES_KEY)).not.toMatch(/Tajna|Zeleni/);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });
});

const conflictOnce = (then: AdminDocument) =>
  vi
    .fn<Update>()
    .mockResolvedValueOnce({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 4 })
    .mockResolvedValueOnce({ ok: true, value: then });

/** The document as the form loads it, and then as another save left it. */
const readTwice = (theirs: AdminDocument) =>
  vi.fn<Read>().mockResolvedValueOnce({ ok: true, value: TEA }).mockResolvedValue({
    ok: true,
    value: theirs,
  });

describe('a save that another save got ahead of (ADR 0135)', () => {
  const THEIRS: AdminDocument = {
    ...TEA,
    _version: 4,
    title: 'Njihov naslov',
    body: 'Njihov tekst.',
  };

  // WCAG 3.1.2: the values shown are content, the sentences around them are not.
  test('says the language of each localized text it shows, and of nothing else', async () => {
    open(`${PATH}?locale=hr`, {
      read: readTwice({ ...THEIRS, category: 'guide' }),
      update: conflictOnce({ ...THEIRS, _version: 5 }),
    });

    await userEvent.type(await field(/^Title/), ' moj');
    await save();
    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Another save changed this document',
    });
    const merge = within(heading.closest('section') ?? heading);

    // Changed by both: each of the two texts to choose from.
    expect(merge.getByText('Zeleni čaj moj').getAttribute('lang')).toBe('hr');
    expect(merge.getByText('Njihov naslov').getAttribute('lang')).toBe('hr');
    // Changed by the other save only: the text before and the text now.
    expect(merge.getByText('Lišće.').getAttribute('lang')).toBe('hr');
    expect(merge.getByText('Njihov tekst.').getAttribute('lang')).toBe('hr');
    // The label of an option is a text of the interface.
    expect(merge.getByText('Guide').closest('[lang]') ?? document.documentElement).toBe(
      document.documentElement,
    );
    expect(
      merge.getByText('Another save changed this document').closest('[lang]') ??
        document.documentElement,
    ).toBe(document.documentElement);
  });

  test('reads the document again, saves nothing, and shows who changed what; focus goes to the screen', async () => {
    const read = readTwice(THEIRS);
    const update = conflictOnce({ ...THEIRS, _version: 5 });
    open(PATH, { read, update });

    await userEvent.type(await field(/^Slug/), '-moj');
    await save();

    const heading = await screen.findByRole('heading', {
      level: 2,
      name: 'Another save changed this document',
    });
    expect(document.activeElement).toBe(heading);
    expect(read).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(1);
    const region = screen.getByRole('region', { name: 'Another save changed this document' });
    // Only the other save changed the title and the body; only the editor changed the slug.
    expect(region.textContent).toMatch(/Title.*Only the other save changed this.*Njihov naslov/);
    expect(region.textContent).toMatch(/Slug.*Only you changed this.*zeleni-caj-moj/);
    expect(region.textContent).toMatch(/It was.*Lišće\..*The other.*Njihov tekst\./);
    // A field nobody changed is not shown.
    expect(region.textContent).not.toMatch(/Category|Published on|Internal notes/);
    expect(screen.queryByRole('radio')).toBeNull();
    // The form is out of the way, and what was typed is still in it.
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  test('confirming saves the merge on the new version: mine where only I changed, nothing of theirs sent back', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5, slug: 'zeleni-caj-moj' });
    open(PATH, { read: readTwice(THEIRS), update });

    await userEvent.type(await field(/^Slug/), '-moj');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Save with these values' }));

    expect(await screen.findByText('Saved.')).toBeDefined();
    expect(update).toHaveBeenCalledTimes(2);
    expect(update.mock.calls[1]?.[1]).toEqual({ id: ID, version: 4 });
    expect(update.mock.calls[1]?.[2]).toEqual({ slug: 'zeleni-caj-moj' });
    // The form shows the merged document.
    expect((await field(/^Title/)).value).toBe('Njihov naslov');
    expect((await field(/^Slug/)).value).toBe('zeleni-caj-moj');
    expect(screen.queryByRole('region', { name: 'Another save changed this document' })).toBeNull();
  });

  test('a field both changed is a choice between the two values, with the value it had', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5, body: 'Moj tekst.' });
    open(PATH, { read: readTwice(THEIRS), update });

    const body = await field('Body');
    await userEvent.clear(body);
    await userEvent.type(body, 'Moj tekst.');
    await save();

    const group = await screen.findByRole('group', {
      name: 'Body',
      description:
        'You and the other save both changed this. Choose which value to keep. It was: Lišće.',
    });
    expect(group).toBeDefined();
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: 'Keep mine: Moj tekst.' }).checked,
    ).toBe(false);
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: 'Take the other: Njihov tekst.' })
        .checked,
    ).toBe(false);
  });

  test('without a choice nothing is saved, the screen says so at the field, and focus goes to what it says', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5 });
    open(PATH, { read: readTwice(THEIRS), update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Save with these values' }));

    const alert = await screen.findByText(
      'Not saved: choose a value for each field that you and the other save both changed.',
    );
    expect(document.activeElement).toBe(alert);
    expect(
      screen.getByRole('group', { name: 'Body', description: /Choose one of the two\./ }),
    ).toBeDefined();
    expect(update).toHaveBeenCalledTimes(1);
  });

  test('the chosen value is what is saved: mine is sent, the other is not', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5, body: 'Lišće. Moje.' });
    open(PATH, { read: readTwice(THEIRS), update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();
    await userEvent.click(await screen.findByRole('radio', { name: /^Keep mine/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save with these values' }));

    await screen.findByText('Saved.');
    expect(update.mock.calls[1]?.[2]).toEqual({ body: 'Lišće. Moje.' });
  });

  test('when every choice is the other value, nothing is left to save: the form shows the current version and says so', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5 });
    open(PATH, { read: readTwice(THEIRS), update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();
    await userEvent.click(await screen.findByRole('radio', { name: /^Take the other/ }));
    await userEvent.click(screen.getByRole('button', { name: 'Save with these values' }));

    const said = await screen.findByText(
      'You now see the current version. Nothing of yours had to be saved.',
    );
    expect(update).toHaveBeenCalledTimes(1);
    expect((await field('Body')).value).toBe('Njihov tekst.');
    // The button that was pressed is gone: focus goes to what the form says.
    expect(document.activeElement).toBe(said.parentElement);
  });

  test('when the other save changed nothing in this locale, the screen says so and one confirmation saves', async () => {
    const elsewhere = { ...TEA, _version: 4 };
    const update = conflictOnce({ ...TEA, _version: 5, body: 'Lišće. Moje.' });
    open(PATH, { read: readTwice(elsewhere), update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();

    expect(
      await screen.findByText(
        'The other save changed nothing in this language. Your changes can be saved as they are.',
      ),
    ).toBeDefined();
    await userEvent.click(screen.getByRole('button', { name: 'Save with these values' }));

    await screen.findByText('Saved.');
    expect(update.mock.calls[1]?.[1]).toEqual({ id: ID, version: 4 });
    expect(update.mock.calls[1]?.[2]).toEqual({ body: 'Lišće. Moje.' });
  });

  test('a conflict again shows the screen again, against the version the editor saw last', async () => {
    const later: AdminDocument = { ...THEIRS, _version: 5, title: 'Još noviji naslov' };
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce({ ok: true, value: TEA })
      .mockResolvedValueOnce({ ok: true, value: THEIRS })
      .mockResolvedValue({ ok: true, value: later });
    const update = vi
      .fn<Update>()
      .mockResolvedValueOnce({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 4 })
      .mockResolvedValueOnce({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 5 })
      .mockResolvedValueOnce({
        ok: true,
        value: { ...later, _version: 6, slug: 'zeleni-caj-moj' },
      });
    open(PATH, { read, update });

    await userEvent.type(await field(/^Slug/), '-moj');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Save with these values' }));

    // The second screen: only the title changed since the first, and the slug is still mine.
    await waitFor(() => {
      expect(read).toHaveBeenCalledTimes(3);
    });
    const region = await screen.findByRole('region', {
      name: 'Another save changed this document',
    });
    await waitFor(() => {
      expect(region.textContent).toMatch(/Njihov naslov.*Još noviji naslov/);
    });
    expect(region.textContent).not.toMatch(/Njihov tekst/);
    await userEvent.click(screen.getByRole('button', { name: 'Save with these values' }));

    await screen.findByText('Saved.');
    expect(update.mock.calls[2]?.[1]).toEqual({ id: ID, version: 5 });
    expect(update.mock.calls[2]?.[2]).toEqual({ slug: 'zeleni-caj-moj' });
  });

  test('going back keeps what was typed and saves nothing', async () => {
    const update = conflictOnce({ ...THEIRS, _version: 5 });
    open(PATH, { read: readTwice(THEIRS), update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();
    await userEvent.click(await screen.findByRole('button', { name: 'Back to my changes' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/Nothing was saved\. Your changes are still here/);
    expect(document.activeElement).toBe(alert);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
    expect(update).toHaveBeenCalledTimes(1);
  });

  test('a document that was deleted meanwhile is said plainly, and what was typed stays to be copied', async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce({ ok: true, value: TEA })
      .mockResolvedValue({ ok: false, code: 'NOT_FOUND' });
    open(PATH, { read, update: conflictOnce(TEA) });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/was deleted, or can no longer be read/);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
    expect(screen.queryByRole('region', { name: 'Another save changed this document' })).toBeNull();
  });

  test('when the current version cannot be read, that is said, and what was typed stays', async () => {
    const read = vi
      .fn<Read>()
      .mockResolvedValueOnce({ ok: true, value: TEA })
      .mockRejectedValue(new SdkError('network', {}));
    open(PATH, { read, update: conflictOnce(TEA) });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /the current version could not be read/,
    );
    expect((await field('Body')).value).toBe('Lišće. Moje.');
  });

  test('a choice shows the label of an option, and words for an emptied value', async () => {
    const theirs: AdminDocument = { ...TEA, _version: 4, category: 'guide', body: null };
    open(PATH, { read: readTwice(theirs), update: conflictOnce(theirs) });

    await field(/^Title/);
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Category' }), '');
    await userEvent.type(await field('Body'), '!');
    await save();

    expect(
      await screen.findByRole('group', { name: 'Category', description: /It was: News$/ }),
    ).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Keep mine: (empty)' })).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Take the other: Guide' })).toBeDefined();
    expect(screen.getByRole('radio', { name: 'Take the other: (empty)' })).toBeDefined();
  });

  test('the screen is in the language of the interface', async () => {
    localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"hr"}');
    open(PATH, { read: readTwice(THEIRS), update: conflictOnce(THEIRS) });

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('button', { name: 'Spremi' }));

    expect(
      await screen.findByRole('heading', {
        level: 2,
        name: 'Drugo spremanje je promijenilo ovaj dokument',
      }),
    ).toBeDefined();
    expect(screen.getByRole('radio', { name: /^Zadrži moje: / })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Natrag na moje izmjene' })).toBeDefined();
  });
});

describe('publish and unpublish (ADR 0083, 0085, 0088)', () => {
  const PUBLISHED: AdminDocument = {
    ...TEA,
    _status: 'published',
    _publishedAt: '2026-12-12T10:00:00.000Z',
  };

  test('the form says the status of the document, and when it was published', async () => {
    open(PATH, { read: () => ok(PUBLISHED) });

    await field(/^Title/);
    const status = screen.getByText('Status').closest('dl');
    expect(status?.textContent).toMatch(/Status\s*Published\s*Published at\s*Dec 12, 2026/);
    // In the time zone of the project, which is named: 10:00 UTC is 11:00 in Zagreb (ADR 0163).
    expect(status?.textContent).toMatch(/11:00.*\(Europe\/Zagreb\)/);
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeDefined();
  });

  test('a draft has nothing to unpublish, and a new document nothing to publish', async () => {
    open(PATH);
    await field(/^Title/);
    expect(screen.getByRole('button', { name: 'Publish' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Unpublish' })).toBeNull();
    cleanup();

    open('/admin/collections/articles/new');
    await field(/^Title/);
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
  });

  test('publish names the version the form holds, and the form then says the new status', async () => {
    const publish = vi.fn<Publish>(() => ok(PUBLISHED));
    open(`${PATH}?locale=hr`, { publish });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    expect((await screen.findByRole('status')).textContent).toBe('Published.');
    expect(publish).toHaveBeenCalledWith('articles', { id: ID, version: 3 }, { locale: 'hr' });
    expect(screen.getByText('Status').closest('dl')?.textContent).toMatch(/Published/);
    expect(screen.getByRole('button', { name: 'Unpublish' })).toBeDefined();
  });

  test('with unsaved changes nothing is published: what is published is what is saved', async () => {
    const publish = vi.fn<Publish>(never);
    open(PATH, { publish });

    await userEvent.type(await field('Body'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/save your changes first/);
    expect(document.activeElement).toBe(alert);
    expect(publish).not.toHaveBeenCalled();
  });

  test('a publish the server refuses names every field and locale that blocks it', async () => {
    const publish = vi.fn<Publish>(() =>
      Promise.resolve({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [
          { field: 'slug', locale: 'hr', rule: 'required', message: 's' },
          { field: 'slug', locale: 'en', rule: 'required', message: 's' },
          { field: 'body', locale: 'en', rule: 'required', message: 's' },
        ],
      }),
    );
    open(`${PATH}?locale=hr`, { publish });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    const slug = await screen.findByRole('textbox', {
      name: /^Slug/,
      description: /This field must have a value\./,
    });
    expect(document.activeElement).toBe(slug);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/Not published\. See what is missing below\./);
    expect(alert.textContent).toMatch(/slug: \(en\) This field must have a value\./);
    expect(alert.textContent).toMatch(/body: \(en\) This field must have a value\./);
  });

  test('a publish that another save got ahead of shows what changed, and saves nothing', async () => {
    const theirs: AdminDocument = { ...TEA, _version: 4, title: 'Njihov naslov' };
    const publish = vi.fn<Publish>(() =>
      Promise.resolve({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 4 }),
    );
    const update = vi.fn<Update>(never);
    open(PATH, { read: readTwice(theirs), publish, update });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    expect(
      await screen.findByText(
        'You changed nothing in this language. Continue to see the current version.',
      ),
    ).toBeDefined();
    await userEvent.click(
      screen.getByRole('button', { name: 'Continue with the current version' }),
    );

    expect((await field(/^Title/)).value).toBe('Njihov naslov');
    expect(update).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(1);
    // The next publish names the version the editor has now seen.
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));
    await waitFor(() => {
      expect(publish).toHaveBeenCalledTimes(2);
    });
    expect(publish.mock.calls[1]?.[1]).toEqual({ id: ID, version: 4 });
  });

  test('a slug another published document has is said at its field', async () => {
    const publish = vi.fn<Publish>(() =>
      Promise.resolve({ ok: false, code: 'UNIQUE_VIOLATION', field: 'slug', locale: 'hr' }),
    );
    open(PATH, { publish });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    expect(
      await screen.findByRole('textbox', {
        name: /^Slug/,
        description: /Another document already has this value\./,
      }),
    ).toBeDefined();
    expect(screen.getByRole('alert').textContent).toMatch(/Not published/);
  });

  test('a publish that fails on the way is said and not repeated', async () => {
    const publish = vi.fn<Publish>(() => Promise.reject(new SdkError('network', {})));
    open(PATH, { publish });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(
      /Nothing was changed; try again/,
    );
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test('unpublish asks first, and without a yes nothing is asked of the server', async () => {
    const unpublish = vi.fn<Unpublish>(never);
    open(PATH, { read: () => ok(PUBLISHED), unpublish });

    await field(/^Title/);
    await userEvent.click(screen.getByRole('button', { name: 'Unpublish' }));

    const dialog = await screen.findByRole('alertdialog', { name: 'Unpublish this document?' });
    expect(
      within(dialog).getByText(
        'It will no longer be public, in any language. The document itself stays.',
      ),
    ).toBeDefined();
    expect(document.activeElement).toBe(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(unpublish).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Unpublish' }));
    });
  });

  test('unpublish names no version, keeps what is typed, and the form then says the document is a draft', async () => {
    // The server has a newer version by now; the form must not take it as its base.
    const unpublish = vi.fn<Unpublish>(() =>
      ok({ ...TEA, _version: 9, title: 'Tuđi naslov', _status: 'draft', _publishedAt: null }),
    );
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4, body: 'Lišće.!' }));
    open(`${PATH}?locale=hr`, { read: () => ok(PUBLISHED), unpublish, update });

    await userEvent.type(await field('Body'), '!');
    await userEvent.click(screen.getByRole('button', { name: 'Unpublish' }));
    await userEvent.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Unpublish' }),
    );

    const said = await screen.findByText('Unpublished. The document is no longer public.');
    expect(unpublish).toHaveBeenCalledWith('articles', ID, { locale: 'hr' });
    expect(screen.getByText('Status').closest('dl')?.textContent).toMatch(/Status\s*Draft$/);
    expect(screen.queryByRole('button', { name: 'Unpublish' })).toBeNull();
    // The button that was pressed is gone: focus goes to what the form says.
    expect(document.activeElement).toBe(said.parentElement);
    expect((await field('Body')).value).toBe('Lišće.!');
    expect((await field(/^Title/)).value).toBe('Zeleni čaj');
    // A save after it is still based on the version the form was loaded with.
    await save();
    await screen.findByText('Saved.');
    expect(update.mock.calls[0]?.[1]).toEqual({ id: ID, version: 3 });
  });

  test('a collection without drafts has no status and nothing to publish', async () => {
    const history = createMemoryHistory({ initialEntries: [PATH] });
    const first = PROJECT.collections[0];
    if (first === undefined) throw new Error('The project of this test has a collection.');
    const client: AdminClient = {
      collections: () =>
        Promise.resolve({ ...PROJECT, collections: [{ ...first, drafts: false }] }),
      list: () => Promise.resolve({ ok: true, value: { documents: [] } }),
      read: () =>
        ok({
          id: ID,
          _version: 3,
          _createdAt: TEA._createdAt,
          _updatedAt: TEA._updatedAt,
          title: 'Zeleni čaj',
        }),
      create: never,
      update: never,
      publish: never,
      unpublish: never,
    };
    render(<App client={client} queryClient={createQueryClient()} history={history} />);

    await field(/^Title/);
    expect(screen.queryByText('Status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDefined();
    // It is not delivered: a save is public nowhere, and nothing says it is.
    expect(screen.queryByText(/public at once/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Save' }).getAttribute('aria-describedby'),
    ).toBeNull();
    // Nothing of such a collection is published, so "never published" would
    // say nothing of a private field: the form says that it is not public.
    expect(
      screen.getByRole('textbox', {
        name: 'Internal notes',
        description: 'For editors only. It is not public. 0 / 200',
      }),
    ).toBeDefined();
    expect(screen.queryByText(/never published/)).toBeNull();
  });

  // ADR 0186.
  test('a collection without drafts that is delivered says that a save is public at once, as what the button is described by', async () => {
    const history = createMemoryHistory({ initialEntries: [PATH] });
    const first = PROJECT.collections[0];
    if (first === undefined) throw new Error('The project of this test has a collection.');
    const client: AdminClient = {
      collections: () =>
        Promise.resolve({
          ...PROJECT,
          collections: [{ ...first, drafts: false, delivery: true }],
        }),
      list: () => Promise.resolve({ ok: true, value: { documents: [] } }),
      read: () =>
        ok({
          id: ID,
          _version: 3,
          _createdAt: TEA._createdAt,
          _updatedAt: TEA._updatedAt,
          title: 'Zeleni čaj',
        }),
      create: never,
      update: never,
      publish: never,
      unpublish: never,
    };
    render(<App client={client} queryClient={createQueryClient()} history={history} />);

    await field(/^Title/);
    const sentence =
      'Saving is public at once. This collection has no drafts: everyone can read what you save, except the private fields.';
    const save = screen.getByRole('button', { name: 'Save' });
    const described = save.getAttribute('aria-describedby') ?? '';
    expect(described).not.toBe('');
    expect(document.getElementById(described)?.textContent).toBe(sentence);
    expect(screen.getAllByText(sentence)).toHaveLength(1);
    // The sentence says "except the private fields", and a private field says the same of itself.
    expect(
      screen.getByRole('textbox', {
        name: 'Internal notes',
        description: 'For editors only. It is not public. 0 / 200',
      }),
    ).toBeDefined();
    expect(screen.queryByText(/never published/)).toBeNull();
  });

  test('a collection with drafts says no such thing: a save there is a draft', async () => {
    open(PATH);

    await field(/^Title/);
    expect(screen.queryByText(/public at once/)).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Save' }).getAttribute('aria-describedby'),
    ).toBeNull();
  });
});
