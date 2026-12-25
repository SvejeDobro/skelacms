// @vitest-environment jsdom
import type { AdminClient, AdminDocument, ProjectDescription } from '@skelacms/sdk';
import { SdkError } from '@skelacms/sdk';
import { createMemoryHistory, type RouterHistory } from '@tanstack/react-router';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { App } from './app.tsx';
import { createQueryClient } from './data/query-client.ts';
import { PREFERENCES_KEY } from './storage/preferences.ts';

// The shell and the list, as an editor meets them (plan repository, ADR
// 0132, 0133, 0137, 0138): the whole application over a client that
// answers from memory.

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
          name: 'title',
          type: 'text',
          required: 'always',
          localized: true,
          private: false,
          hasDefault: false,
          filterable: true,
          sortable: true,
        },
      ],
    },
  ],
};

const article = (
  number: number,
  title: string | null,
  status: 'draft' | 'published' | 'changed',
): AdminDocument => ({
  id: `018f4e9a-0000-7000-8000-00000000000${number}`,
  _version: 1,
  _createdAt: '2026-12-01T08:00:00.000Z',
  _updatedAt: `2026-12-1${number}T09:30:00.000Z`,
  _status: status,
  _publishedAt: null,
  title,
});

const FIVE = [
  article(1, 'Zeleni čaj', 'draft'),
  article(2, 'Crni čaj', 'published'),
  article(3, 'Kava', 'changed'),
  article(4, null, 'draft'),
  article(5, 'Voda', 'draft'),
];

type List = AdminClient['list'];

function client(list: List): AdminClient {
  const never = () => Promise.reject(new Error('This test does not write.'));
  return {
    collections: () => Promise.resolve(PROJECT),
    list,
    read: never,
    create: never,
    update: never,
    publish: never,
    unpublish: never,
  };
}

const done = (documents: readonly AdminDocument[], nextCursor?: string) =>
  Promise.resolve({
    ok: true as const,
    value: { documents, ...(nextCursor === undefined ? {} : { nextCursor }) },
  });

function open(address: string, list: List): { history: RouterHistory; list: List } {
  const history = createMemoryHistory({ initialEntries: [address] });
  render(<App client={client(list)} queryClient={createQueryClient()} history={history} />);
  return { history, list };
}

const address = (history: RouterHistory): string =>
  history.location.pathname + history.location.search;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"en"}');
});
afterEach(cleanup);

describe('the list of a collection', () => {
  test('shows the title, the status and the time of the last change of each document, newest change first', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    open('/admin/collections/articles', list);

    const table = await screen.findByRole('table', { name: '5 documents shown' });
    const rows = within(table).getAllByRole('row');
    const row = (index: number): HTMLElement => {
      const found = rows[index];
      if (found === undefined) throw new Error(`The table has no row ${index}.`);
      return found;
    };

    expect(
      within(row(0))
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Title', 'Status', 'Last changed (Europe/Zagreb)']);
    expect(within(table).getByRole('rowheader', { name: 'Zeleni čaj' })).toBeDefined();
    expect(within(row(1)).getByText('Draft')).toBeDefined();
    expect(within(row(2)).getByText('Published')).toBeDefined();
    expect(within(row(3)).getByText('Published, with changes')).toBeDefined();
    expect(within(row(1)).getByText(/Dec 11, 2026/)).toBeDefined();
    // A document with no title in this locale still has a row with a name.
    expect(within(table).getByRole('rowheader', { name: 'Untitled' })).toBeDefined();
    expect(screen.getByRole('heading', { level: 1, name: 'Articles' })).toBeDefined();

    expect(list).toHaveBeenCalledWith(
      'articles',
      expect.objectContaining({
        locale: 'hr',
        limit: 25,
        sort: [{ field: '_updatedAt', direction: 'desc' }],
      }),
    );
    expect(list.mock.calls[0]?.[1]).not.toHaveProperty('filter');
    expect(list.mock.calls[0]?.[1]).not.toHaveProperty('after');
  });

  // ADR 0185: such a collection has no publish, so a document of it has no
  // status. The column is not there, rather than there and empty.
  test('a collection without drafts has no column for a status', async () => {
    const first = PROJECT.collections[0];
    if (first === undefined) throw new Error('The project of this test has a collection.');
    const history = createMemoryHistory({ initialEntries: ['/admin/collections/articles'] });
    const { _status, _publishedAt, ...saved } = article(1, 'Zeleni čaj', 'draft');
    expect([_status, _publishedAt]).toEqual(['draft', null]);
    render(
      <App
        client={{
          ...client(() => done([saved])),
          collections: () =>
            Promise.resolve({ ...PROJECT, collections: [{ ...first, drafts: false }] }),
        }}
        queryClient={createQueryClient()}
        history={history}
      />,
    );

    const table = await screen.findByRole('table', { name: '1 document shown' });
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual(['Title', 'Last changed (Europe/Zagreb)']);
    expect(within(table).getAllByRole('cell')).toHaveLength(1);
    expect(within(table).getByRole('rowheader', { name: 'Zeleni čaj' })).toBeDefined();
    expect(within(table).queryByText('Draft')).toBeNull();
  });

  // WCAG 3.1.2: the interface is English, the titles are in the locale of the list.
  test('says the language of each title, and not of the words for a document without one', async () => {
    open(
      '/admin/collections/articles?locale=hr',
      vi.fn<List>(() => done(FIVE)),
    );

    await screen.findByRole('table');

    expect(screen.getByText('Zeleni čaj').getAttribute('lang')).toBe('hr');
    expect(screen.getByText('Kava').getAttribute('lang')).toBe('hr');
    // Nothing nearer than the page says a language for it.
    expect(screen.getByText('Untitled').closest('[lang]')).toBe(document.documentElement);
    expect(screen.getByRole('link', { name: 'Zeleni čaj' })).toBeDefined();
  });

  test('a title, a locale and a cursor in the URL are what the server is asked for', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    open('/admin/collections/articles?locale=en&title=tea&after=eyJ2IjoxfQ', list);

    await screen.findByRole('table');

    expect(list).toHaveBeenCalledWith(
      'articles',
      expect.objectContaining({
        locale: 'en',
        filter: { title: { contains: 'tea' } },
        after: 'eyJ2IjoxfQ',
      }),
    );
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter by title' }).value).toBe(
      'tea',
    );
  });

  // ADR 0133: a value that fails its check is dropped, and the corrected
  // URL takes the place of the one that was asked for. The back button
  // must not lead to the address that was wrong.
  test('a URL with values that fail their checks is corrected in place: the entry in the history is replaced', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    const { history } = open(
      '/admin/collections/articles?locale=HR%22%3B&sort=nonsense&after=..%2Fx&title=tea',
      list,
    );

    await screen.findByRole('table');

    await waitFor(() => {
      expect(address(history)).toBe('/admin/collections/articles?title=tea');
    });
    expect(history.length).toBe(1);
    // No link on the page carries what the check dropped.
    for (const link of screen.getAllByRole('link')) {
      expect(link.getAttribute('href')).not.toMatch(/HR|nonsense|\.\./);
    }
    expect(list.mock.calls.every(([, query]) => query?.locale === 'hr')).toBe(true);
    expect(list.mock.calls.every(([, query]) => query?.after === undefined)).toBe(true);
  });

  // ADR 0143: a locale that passes its pattern and that the project does
  // not have is replaced like any other wrong parameter.
  test('a locale the project does not have is replaced in the URL by the one the screen shows, in place', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    const { history } = open('/admin/collections/articles?locale=de&title=tea', list);

    await screen.findByRole('table');

    await waitFor(() => {
      expect(address(history)).toBe('/admin/collections/articles?locale=hr&title=tea');
    });
    expect(history.length).toBe(1);
    expect(list.mock.calls.every(([, query]) => query?.locale === 'hr')).toBe(true);
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Content language' }).value,
    ).toBe('hr');
  });

  test('it is replaced by the locale used last, when the project has that one', async () => {
    localStorage.setItem(PREFERENCES_KEY, '{"version":1,"language":"en","contentLocale":"en"}');
    const list = vi.fn<List>(() => done(FIVE));
    const { history } = open('/admin/collections/articles?locale=de', list);

    await screen.findByRole('table');

    await waitFor(() => {
      expect(address(history)).toBe('/admin/collections/articles?locale=en');
    });
    expect(list.mock.calls.every(([, query]) => query?.locale === 'en')).toBe(true);
  });

  test('the filter waits until the typing stops: one request for a word, the URL written once, no new entry in the history', async () => {
    const list = vi.fn<List>((_collection, query) =>
      done(query?.filter === undefined ? FIVE : FIVE.slice(0, 2)),
    );
    const { history } = open('/admin/collections/articles?after=eyJ2IjoxfQ', list);
    const user = userEvent.setup();
    await screen.findByRole('table', { name: '5 documents shown' });
    const before = list.mock.calls.length;

    const box = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter by title' });
    await user.type(box, 'čaj');

    // The field shows every letter at once; the server has not been asked yet.
    expect(box.value).toBe('čaj');
    expect(list.mock.calls.length).toBe(before);

    await screen.findByRole('table', { name: '2 documents shown' });
    const asked = list.mock.calls.slice(before).map(([, query]) => query?.filter);
    expect(asked).toEqual([{ title: { contains: 'čaj' } }]);
    // A new filter starts at the first page.
    expect(list.mock.lastCall?.[1]).not.toHaveProperty('after');
    expect(decodeURIComponent(address(history))).toBe('/admin/collections/articles?title=čaj');
    expect(history.length).toBe(1);
  });

  test('a request the filter no longer needs is aborted', async () => {
    const signals = new Map<string, AbortSignal | undefined>();
    const list = vi.fn<List>((_collection, query) => {
      const filter = query?.filter as { title: { contains: string } } | undefined;
      if (filter === undefined) return done(FIVE);
      signals.set(filter.title.contains, query?.signal);
      // The first answer never arrives; the second does.
      return filter.title.contains === 'a' ? new Promise(() => undefined) : done(FIVE.slice(0, 2));
    });
    open('/admin/collections/articles', list);
    const user = userEvent.setup();
    await screen.findByRole('table', { name: '5 documents shown' });
    const box = screen.getByRole('searchbox', { name: 'Filter by title' });

    await user.type(box, 'a');
    await waitFor(() => {
      expect(signals.has('a')).toBe(true);
    });
    expect(signals.get('a')?.aborted).toBe(false);

    await user.type(box, 'b');

    await screen.findByRole('table', { name: '2 documents shown' });
    expect(signals.get('a')?.aborted).toBe(true);
    expect(signals.get('ab')?.aborted).toBe(false);
  });

  test('the field follows the URL when a link changes it, and what was typed is not sent after that', async () => {
    const list = vi.fn<List>(() => done(FIVE, 'Y3Vyc29yLTI'));
    const { history } = open('/admin/collections/articles?title=tea', list);
    const user = userEvent.setup();
    await screen.findByRole('table');
    const box = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Filter by title' });
    expect(box.value).toBe('tea');

    history.replace('/admin/collections/articles');

    await waitFor(() => {
      expect(box.value).toBe('');
    });
    await user.click(await screen.findByRole('link', { name: 'Next page' }));
    await waitFor(() => {
      expect(address(history)).toBe('/admin/collections/articles?after=Y3Vyc29yLTI');
    });
    // Longer than the delay of the filter: nothing writes the old title back.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(address(history)).toBe('/admin/collections/articles?after=Y3Vyc29yLTI');
  });

  test('a next page is a link that carries the cursor of the server, and the first page is a link back', async () => {
    const list = vi.fn<List>((_collection, query) =>
      query?.after === undefined ? done(FIVE.slice(0, 2), 'Y3Vyc29yLTI') : done(FIVE.slice(2)),
    );
    const { history } = open('/admin/collections/articles', list);
    const user = userEvent.setup();
    await screen.findByRole('table', { name: '2 documents shown' });
    expect(screen.queryByRole('link', { name: 'First page' })).toBeNull();

    await user.click(screen.getByRole('link', { name: 'Next page' }));

    await screen.findByRole('table', { name: '3 documents shown' });
    expect(address(history)).toBe('/admin/collections/articles?after=Y3Vyc29yLTI');
    expect(list).toHaveBeenLastCalledWith(
      'articles',
      expect.objectContaining({ after: 'Y3Vyc29yLTI' }),
    );
    // The last page has no next one.
    expect(screen.queryByRole('link', { name: 'Next page' })).toBeNull();

    await user.click(screen.getByRole('link', { name: 'First page' }));

    await screen.findByRole('table', { name: '2 documents shown' });
    expect(address(history)).toBe('/admin/collections/articles');
  });

  test('the locale of the content is chosen on the page, goes into the URL and is remembered', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    const { history } = open('/admin/collections/articles', list);
    const user = userEvent.setup();
    await screen.findByRole('table');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Content language' }), 'en');

    await waitFor(() => {
      expect(list).toHaveBeenLastCalledWith('articles', expect.objectContaining({ locale: 'en' }));
    });
    expect(address(history)).toBe('/admin/collections/articles?locale=en');
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '')).toEqual({
      version: 1,
      language: 'en',
      contentLocale: 'en',
    });
  });

  // ASVS 1.2.1, 3.2.2: what an editor wrote is shown as text. Nothing of
  // it becomes an element, a handler or an address.
  test('a title that is markup is shown as the text it is', async () => {
    const hostile = '<img src=x onerror="window.pwned = 1"><script>window.pwned = 1</script>';
    open('/admin/collections/articles', () => done([article(1, hostile, 'draft')]));

    const table = await screen.findByRole('table');

    expect(within(table).getByRole('rowheader').textContent).toBe(hostile);
    expect(table.querySelector('img, script')).toBeNull();
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  test('says so when there is no document, and differently when the filter left none', async () => {
    open('/admin/collections/articles', () => done([]));
    expect((await screen.findByText('There are no documents yet.')).getAttribute('role')).toBe(
      'status',
    );
    cleanup();

    open('/admin/collections/articles?title=tea', () => done([]));
    expect(await screen.findByText('No document matches the filter.')).toBeDefined();
  });

  // ADR 0139: a change of what the filter left is announced, not only shown.
  test('how many documents are shown is said in a live region that stays in the page', async () => {
    open('/admin/collections/articles', (_collection, query) =>
      done(query?.filter === undefined ? FIVE : FIVE.slice(0, 2)),
    );

    await screen.findByRole('table', { name: '5 documents shown' });
    const region = screen.getByRole('status');
    expect(region.textContent).toBe('5 documents shown');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Filter by title' }), 'ka');
    await screen.findByRole('table', { name: '2 documents shown' });

    // The same element, with another text: that is what a reader announces.
    expect(screen.getByRole('status')).toBe(region);
    expect(region.textContent).toBe('2 documents shown');
  });

  test('a query the server refuses is said, and nothing of the answer is shown', async () => {
    open('/admin/collections/articles?after=bm90LWEtY3Vyc29y', () =>
      Promise.resolve({
        ok: false,
        code: 'VALIDATION_FAILED',
        problems: [{ path: 'after', rule: 'cursor', message: 'SECRET-FROM-THE-SERVER' }],
      }),
    );

    expect((await screen.findByRole('alert')).textContent).toBe(
      'The server refused this address. Start again from the first page.',
    );
    expect(screen.queryByText(/SECRET-FROM-THE-SERVER/)).toBeNull();
    expect(screen.getByRole('link', { name: 'First page' })).toBeDefined();
  });

  test('a read that fails is said, with a way to try again; it is not repeated by itself', async () => {
    let fail = true;
    const list = vi.fn<List>(() =>
      fail ? Promise.reject(new SdkError('server', { status: 500 })) : done(FIVE),
    );
    open('/admin/collections/articles', list);
    const user = userEvent.setup();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('This could not be loaded.');
    expect(list).toHaveBeenCalledTimes(1);

    fail = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));

    expect(await screen.findByRole('table')).toBeDefined();
  });

  test('a collection the project does not have is said, and the server is not asked for its documents', async () => {
    const list = vi.fn<List>(() => done(FIVE));
    open('/admin/collections/orders', list);

    expect(
      await screen.findByRole('heading', { name: 'This collection does not exist.' }),
    ).toBeDefined();
    expect(list).not.toHaveBeenCalled();
  });
});

describe('the shell', () => {
  test('names the collections of the project as links, and marks the one that is open', async () => {
    open('/admin/collections/articles', () => done(FIVE));

    const navigation = await screen.findByRole('navigation', { name: 'Collections' });
    const link = await within(navigation).findByRole('link', { name: 'Articles' });

    expect(link.getAttribute('href')).toBe('/admin/collections/articles');
    await waitFor(() => {
      expect(link.getAttribute('aria-current')).toBe('page');
    });
    expect(screen.getByRole('main')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Skip to content' }).getAttribute('href')).toBe(
      '#content',
    );
  });

  test('the first page says what to do next', async () => {
    open('/admin', () => done(FIVE));

    expect(await screen.findByText('Choose a collection.')).toBeDefined();
  });

  test('a path that is no route says so', async () => {
    open('/admin/nothing/here', () => done(FIVE));

    expect(await screen.findByRole('heading', { name: 'This page does not exist.' })).toBeDefined();
  });

  test('the language of the interface is chosen on the page, changes every text at once and is remembered', async () => {
    open('/admin/collections/articles', () => done(FIVE));
    const user = userEvent.setup();
    await screen.findByRole('table', { name: '5 documents shown' });
    expect(document.documentElement.lang).toBe('en');

    await user.selectOptions(screen.getByRole('combobox', { name: 'Language' }), 'hr');

    expect(await screen.findByRole('table', { name: 'Prikazano 5 dokumenata' })).toBeDefined();
    // The page itself says so too: a screen reader chooses its voice by it.
    expect(document.documentElement.lang).toBe('hr');
    expect(screen.getByRole('heading', { level: 1, name: 'Članci' })).toBeDefined();
    expect(
      screen.getByRole('columnheader', { name: 'Zadnja izmjena (Europe/Zagreb)' }),
    ).toBeDefined();
    expect(screen.getByRole('searchbox', { name: 'Filtriraj po naslovu' })).toBeDefined();
    expect(screen.getByText('Objavljeno, s izmjenama')).toBeDefined();
    expect(screen.getByText(/11\. pro 2026\./)).toBeDefined();
    expect(JSON.parse(localStorage.getItem(PREFERENCES_KEY) ?? '')).toEqual({
      version: 1,
      language: 'hr',
    });
  });

  test('with no preference, the language is the first of the browser that the admin has', async () => {
    localStorage.clear();
    vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'hr-HR', 'en-US']);
    open('/admin', () => done(FIVE));

    expect(await screen.findByText('Odaberi kolekciju.')).toBeDefined();
    vi.restoreAllMocks();
  });
});

describe('what the admin keeps in the browser (ADR 0137)', () => {
  test('after a list was read, filtered and paged, the store holds the preferences and nothing else', async () => {
    const list = vi.fn<List>(() => done(FIVE, 'Y3Vyc29yLTI'));
    open('/admin/collections/articles', list);
    const user = userEvent.setup();
    await screen.findByRole('table');

    await user.type(screen.getByRole('searchbox', { name: 'Filter by title' }), 'Zeleni');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Content language' }), 'en');
    await user.click(await screen.findByRole('link', { name: 'Next page' }));
    await waitFor(() => {
      expect(list).toHaveBeenLastCalledWith(
        'articles',
        expect.objectContaining({ after: 'Y3Vyc29yLTI' }),
      );
    });

    expect(Object.keys(localStorage)).toEqual([PREFERENCES_KEY]);
    expect(localStorage.getItem(PREFERENCES_KEY)).toBe(
      '{"version":1,"language":"en","contentLocale":"en"}',
    );
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });
});
