import type { AdminDocument, CollectionDescription, ProjectDescription } from '@skelacms/sdk';
import { getRouteApi, Link } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useState } from 'react';

import { useDocuments, useProject } from '../data/queries.ts';
import { useListSearch } from '../routes/use-list-search.ts';
import { readPreferences, writePreferences } from '../storage/preferences.ts';
import { shownZone } from '../texts/texts.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { Button } from '../ui/button.tsx';
import { Picker } from '../ui/picker.tsx';
import { SearchField } from '../ui/search-field.tsx';
import { Table } from '../ui/table.tsx';

import { useContentLocale } from './content-locale.ts';
import styles from './list.module.css';

const route = getRouteApi('/collections/$collection');

/** How long the filter waits after the last key before it asks the server. */
export const FILTER_DELAY = 300;

/**
 * The text of the filter while it is typed. The URL follows it after
 * `FILTER_DELAY` without a key, so one request is sent for a word and not
 * one for each letter; and it follows the URL when the URL changes for
 * another reason (the back button, a link).
 *
 * @param inUrl the title in the checked search, or the empty text
 * @param commit writes a title into the URL
 */
function useTypedTitle(
  inUrl: string,
  commit: (title: string) => void,
): readonly [string, (typed: string) => void] {
  const [typed, setTyped] = useState(inUrl);
  const [seen, setSeen] = useState(inUrl);
  const [sent, setSent] = useState(inUrl);
  if (inUrl !== seen) {
    setSeen(inUrl);
    // A URL that became what this field sent is its own echo: what was
    // typed since then stays. Any other change is someone else's.
    if (inUrl !== sent) {
      setTyped(inUrl);
      setSent(inUrl);
    }
  }
  const onQuiet = useEffectEvent((title: string) => {
    setSent(title);
    commit(title);
  });
  useEffect(() => {
    if (typed === inUrl) return undefined;
    const timer = setTimeout(() => {
      onQuiet(typed);
    }, FILTER_DELAY);
    return () => {
      clearTimeout(timer);
    };
  }, [typed, inUrl]);
  return [typed, setTyped];
}

/** The list of a collection (plan repository, ADR 0133, 0143): its state is the URL. */
export function ListScreen() {
  const { collection: name } = route.useParams();
  const { texts } = useSpeech();
  const project = useProject();

  if (project.isPending) return <p role="status">{texts.loading}</p>;
  if (project.isError) {
    return (
      <div role="alert">
        <p>{texts.loadFailed}</p>
        <Button onPress={() => void project.refetch()}>{texts.tryAgain}</Button>
      </div>
    );
  }
  const collection = project.data.collections.find((one) => one.name === name);
  if (collection === undefined) return <h1>{texts.unknownCollection}</h1>;
  return <Documents project={project.data} collection={collection} />;
}

function Documents({
  project,
  collection,
}: {
  readonly project: ProjectDescription;
  readonly collection: CollectionDescription;
}) {
  const search = useListSearch();
  const navigate = route.useNavigate();
  const { texts, label, count, moment } = useSpeech();
  const { title, after } = search;
  // A locale the project does not have is replaced in the URL by the one
  // the screen shows (ADR 0143).
  const locale = useContentLocale(project, search.locale, (right) => {
    void navigate({
      replace: true,
      search: {
        locale: right,
        ...(title === undefined ? {} : { title }),
        ...(after === undefined ? {} : { after }),
      },
    });
  });
  const documents = useDocuments({
    collection,
    locale,
    ...(search.title === undefined ? {} : { title: search.title }),
    ...(search.after === undefined ? {} : { after: search.after }),
  });
  const heading = label(collection.labels.plural, collection.name);
  // Every link and every change of the URL is built from the checked
  // search, never by a function of "the previous search": the router hands
  // such a function the parameters as they were written.
  const kept = search.locale === undefined ? {} : { locale };
  const [typed, setTyped] = useTypedTitle(title ?? '', (next) => {
    // A new filter starts at the first page, and replaces the entry in
    // the history: the back button leaves the list.
    void navigate({ replace: true, search: { ...kept, ...(next === '' ? {} : { title: next }) } });
  });
  /** How many documents the page shows; undefined while there are none to count. */
  const shown =
    documents.data?.ok === true && documents.data.value.documents.length > 0
      ? documents.data.value.documents.length
      : undefined;
  const nextCursor = documents.data?.ok === true ? documents.data.value.nextCursor : undefined;
  const titleField = collection.titleField;

  const titleOf = (document: AdminDocument): string => {
    const value = titleField === undefined ? undefined : document[titleField];
    return typeof value === 'string' && value !== '' ? value : texts.untitled;
  };
  // A localized title is in the locale of the list, whatever the language
  // of the interface; "untitled" is a text of the interface (WCAG 3.1.2).
  const titleIsLocalized =
    collection.fields.find((field) => field.name === titleField)?.localized === true;
  const titleLang = (document: AdminDocument): string | undefined =>
    titleIsLocalized && titleOf(document) !== texts.untitled ? locale : undefined;

  return (
    <>
      <h1>{heading}</h1>
      <p>
        <Link
          to="/collections/$collection/new"
          params={{ collection: collection.name }}
          search={kept}
        >
          {texts.newDocument}
        </Link>
      </p>
      <div className={styles['tools']}>
        {titleField === undefined ? null : (
          <SearchField label={texts.filterByTitle} value={typed} onChange={setTyped} />
        )}
        {project.locales.length < 2 ? null : (
          <Picker
            label={texts.contentLocale}
            value={locale}
            options={project.locales.map((code) => ({ value: code, label: code }))}
            onChange={(chosen) => {
              writePreferences({ ...readPreferences(), contentLocale: chosen });
              void navigate({
                search: {
                  locale: chosen,
                  ...(search.title === undefined ? {} : { title: search.title }),
                },
              });
            }}
          />
        )}
      </div>

      {/*
        Always in the page, so that a change of its text is announced. It says
        that the list is loading, that it is empty, or how many documents the
        filter left. The count is also the caption of the table, so that one is
        for a screen reader only.
      */}
      <p role="status" className={shown === undefined ? undefined : styles['announcement']}>
        {documents.isPending
          ? texts.loading
          : documents.data?.ok !== true
            ? null
            : shown === undefined
              ? search.title === undefined
                ? texts.emptyList
                : texts.emptyFiltered
              : count((all) => all.documentsShown, shown)}
      </p>
      {documents.isError ? (
        <div role="alert">
          <p>{texts.loadFailed}</p>
          <Button onPress={() => void documents.refetch()}>{texts.tryAgain}</Button>
        </div>
      ) : null}
      {documents.data === undefined ? null : !documents.data.ok ? (
        <p role="alert">
          {documents.data.code === 'NOT_FOUND' ? texts.unknownCollection : texts.requestRefused}
        </p>
      ) : documents.data.value.documents.length === 0 ? null : (
        <Table
          caption={count((all) => all.documentsShown, documents.data.value.documents.length)}
          columns={[
            { key: 'title', header: texts.columnTitle },
            // A collection without drafts has no status: there is no column
            // of it, and not a column of empty cells (ADR 0185).
            ...(collection.drafts ? [{ key: 'status', header: texts.columnStatus }] : []),
            // The zone of the times of the column, named once (ADR 0163).
            { key: 'updated', header: `${texts.columnUpdated} (${shownZone(project.timeZone)})` },
          ]}
          rows={documents.data.value.documents.map((document) => ({
            key: document.id,
            cells: {
              title: (
                <Link
                  to="/collections/$collection/$id"
                  params={{ collection: collection.name, id: document.id }}
                  search={kept}
                >
                  <span lang={titleLang(document)}>{titleOf(document)}</span>
                </Link>
              ),
              ...(collection.drafts && document._status !== undefined
                ? { status: texts.statuses[document._status] }
                : {}),
              updated: (
                <time dateTime={document._updatedAt}>
                  {moment(document._updatedAt, project.timeZone)}
                </time>
              ),
            },
          }))}
        />
      )}

      <nav className={styles['pages']} aria-label={heading}>
        {search.after === undefined ? null : (
          <Link
            to="/collections/$collection"
            params={{ collection: collection.name }}
            search={{ ...kept, ...(search.title === undefined ? {} : { title: search.title }) }}
          >
            {texts.firstPage}
          </Link>
        )}
        {nextCursor === undefined ? null : (
          <Link
            to="/collections/$collection"
            params={{ collection: collection.name }}
            search={{ ...kept, ...(title === undefined ? {} : { title }), after: nextCursor }}
          >
            {texts.nextPage}
          </Link>
        )}
      </nav>
    </>
  );
}
