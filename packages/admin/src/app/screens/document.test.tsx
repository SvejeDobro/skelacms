// @vitest-environment jsdom
import type { AdminClient, AdminDocument, ProjectDescription } from '@skelacms/sdk';
import { SdkError } from '@skelacms/sdk';
import {
  createBrowserHistory,
  createMemoryHistory,
  type RouterHistory,
} from '@tanstack/react-router';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { App } from '../app.tsx';
import { createQueryClient } from '../data/query-client.ts';
import { PREFERENCES_KEY } from '../storage/preferences.ts';

// The form of a document, as an editor meets it (plan repository, ADR
// 0058, 0097, 0135, 0136, 0137, 0139): the whole application over a client
// that answers from memory.

const text = { localized: true, private: false, filterable: true, sortable: false } as const;

const PROJECT: ProjectDescription = {
  locales: ['hr', 'en'],
  defaultLocale: 'hr',
  collections: [
    {
      name: 'articles',
      labels: {
        singular: { en: 'Article', hr: 'Članak' },
        plural: { en: 'Articles', hr: 'Članci' },
      },
      drafts: true,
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

const ok = (value: AdminDocument) => Promise.resolve({ ok: true as const, value });
const never = () => Promise.reject(new Error('This test does not call this.'));

function open(
  address: string,
  calls: { read?: Read; update?: Update; create?: Create } = {},
): { history: RouterHistory } {
  const history = createMemoryHistory({ initialEntries: [address] });
  const client: AdminClient = {
    collections: () => Promise.resolve(PROJECT),
    list: () => Promise.resolve({ ok: true, value: { documents: [] } }),
    read: calls.read ?? (() => ok(TEA)),
    create: calls.create ?? never,
    update: calls.update ?? never,
    publish: never,
    unpublish: never,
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

  test('a save that another save got ahead of is said, nothing typed is lost, and nothing is read behind the editor', async () => {
    const read = vi.fn<Read>(() => ok(TEA));
    const update = vi.fn<Update>(() =>
      Promise.resolve({ ok: false, code: 'VERSION_CONFLICT', currentVersion: 5 }),
    );
    open(PATH, { read, update });

    await userEvent.type(await field('Body'), ' Moje.');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/someone else saved this document/);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
    expect(read).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(alert);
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
    problems: { field?: string; locale?: string; rule: string; message: string }[],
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

  test('a problem of a field the form does not show, of another locale, or of no field is shown at the top, never dropped', async () => {
    open(PATH, {
      update: refused([
        { field: 'ghost', rule: 'unknownField', message: 'm1' },
        { field: 'title', locale: 'en', rule: 'required', message: 'm2' },
        { rule: 'notAnObject', message: 'm3' },
      ]),
    });

    await userEvent.type(await field(/^Title/), '!');
    await save();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/for reasons outside the fields of this form/);
    expect(alert.textContent).toMatch(/ghost: The server does not know this field\./);
    expect(alert.textContent).toMatch(/title: \(en\) This field must have a value\./);
    expect(alert.textContent).toMatch(/The server could not read what was sent\./);
    expect(document.activeElement).toBe(alert);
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

  test('an empty form is sent too: the server knows the defaults, the browser does not', async () => {
    const create = vi.fn<Create>(() =>
      Promise.resolve({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [{ field: 'title', locale: 'hr', rule: 'required', message: 's' }],
      }),
    );
    open(NEW, { create });

    await field(/^Title/);
    await save();

    expect(await screen.findByText('This field must have a value.')).toBeDefined();
    expect(create).toHaveBeenCalledWith('articles', {}, { locale: 'hr' });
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
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { history } = open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));

    expect(confirm).toHaveBeenCalledWith(
      'You have changes that are not saved. Leave without saving them?',
    );
    expect(history.location.pathname).toBe(PATH);
    expect((await field('Body')).value).toBe('Lišće. Moje.');
  });

  test('confirming leaves', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { history } = open(PATH);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/admin/collections/articles');
    });
  });

  test('changing the locale of the content is leaving too', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { history } = open(`${PATH}?locale=hr`);

    await userEvent.type(await field('Body'), ' Moje.');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Content language' }), 'en');

    expect(confirm).toHaveBeenCalledTimes(1);
    expect(address(history)).toBe(`${PATH}?locale=hr`);
  });

  test('with nothing changed, and after a save, nobody is asked', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const update = vi.fn<Update>(() => ok({ ...TEA, _version: 4, body: 'Lišće.!' }));
    const { history } = open(PATH, { update });

    await userEvent.type(await field('Body'), '!');
    await save();
    await screen.findByText('Saved.');
    await userEvent.click(screen.getByRole('link', { name: 'Back to the list' }));

    await waitFor(() => {
      expect(history.location.pathname).toBe('/admin/collections/articles');
    });
    expect(confirm).not.toHaveBeenCalled();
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
