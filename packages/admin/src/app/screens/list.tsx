import type { AdminDocument, CollectionDescription, ProjectDescription } from '@skelacms/sdk';
import { getRouteApi, Link } from '@tanstack/react-router';

import { useDocuments, useProject } from '../data/queries.ts';
import { useListSearch } from '../routes/use-list-search.ts';
import { readPreferences, writePreferences } from '../storage/preferences.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { Button } from '../ui/button.tsx';
import { Picker } from '../ui/picker.tsx';
import { SearchField } from '../ui/search-field.tsx';
import { Table } from '../ui/table.tsx';

import styles from './list.module.css';

const route = getRouteApi('/collections/$collection');

/**
 * The locale of the content a list shows: the one in the URL when the
 * project has it, else the one used last, else the default of the project.
 */
export function contentLocaleOf(
  project: ProjectDescription,
  asked: string | undefined,
  remembered: string | undefined,
): string {
  for (const candidate of [asked, remembered]) {
    if (candidate !== undefined && project.locales.includes(candidate)) return candidate;
  }
  return project.defaultLocale;
}

/** The list of a collection (plan repository, ADR 0133): its state is the URL. */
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
  const locale = contentLocaleOf(project, search.locale, readPreferences().contentLocale);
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
  const kept = search.locale === undefined ? {} : { locale: search.locale };
  const nextCursor = documents.data?.ok === true ? documents.data.value.nextCursor : undefined;
  const titleField = collection.titleField;

  const titleOf = (document: AdminDocument): string => {
    const value = titleField === undefined ? undefined : document[titleField];
    return typeof value === 'string' && value !== '' ? value : texts.untitled;
  };

  return (
    <>
      <h1>{heading}</h1>
      <div className={styles['tools']}>
        {titleField === undefined ? null : (
          <SearchField
            label={texts.filterByTitle}
            value={search.title ?? ''}
            onChange={(title) => {
              // A new filter starts at the first page, and replaces the
              // entry in the history: the back button leaves the list.
              void navigate({
                replace: true,
                search: { ...kept, ...(title === '' ? {} : { title }) },
              });
            }}
          />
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

      {documents.isPending ? <p role="status">{texts.loading}</p> : null}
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
      ) : documents.data.value.documents.length === 0 ? (
        <p>{search.title === undefined ? texts.emptyList : texts.emptyFiltered}</p>
      ) : (
        <Table
          caption={count((all) => all.documentsShown, documents.data.value.documents.length)}
          columns={[
            { key: 'title', header: texts.columnTitle },
            { key: 'status', header: texts.columnStatus },
            { key: 'updated', header: texts.columnUpdated },
          ]}
          rows={documents.data.value.documents.map((document) => ({
            key: document.id,
            cells: {
              title: titleOf(document),
              status: document._status === undefined ? '' : texts.statuses[document._status],
              updated: <time dateTime={document._updatedAt}>{moment(document._updatedAt)}</time>,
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
            search={{ ...search, after: nextCursor }}
          >
            {texts.nextPage}
          </Link>
        )}
      </nav>
    </>
  );
}
