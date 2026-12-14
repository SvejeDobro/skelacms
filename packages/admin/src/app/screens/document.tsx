import {
  type AdminDocument,
  type CollectionDescription,
  type FieldDescription,
  type ProjectDescription,
  type RequestProblem,
  SdkError,
} from '@skelacms/sdk';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { type ReactNode, useEffect, useRef, useState } from 'react';

import { useAdminClient } from '../data/admin-client-context.tsx';
import { useDocument, useProject } from '../data/queries.ts';
import { DOCUMENT_ID } from '../routes/document-search.ts';
import { useDocumentSearch, useNewDocumentSearch } from '../routes/use-document-search.ts';
import { readPreferences, writePreferences } from '../storage/preferences.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import type { KnownRule } from '../texts/texts.ts';
import { Button } from '../ui/button.tsx';
import { DateField } from '../ui/date-field.tsx';
import { Picker } from '../ui/picker.tsx';
import { TextField } from '../ui/text-field.tsx';

import { useContentLocale } from './content-locale.ts';
import styles from './document.module.css';
import {
  changesOf,
  emptyRequired,
  type FormValues,
  isRequiredOnSave,
  sortProblems,
  valuesOf,
} from './form-state.ts';

const editRoute = getRouteApi('/collections/$collection/$id');
const newRoute = getRouteApi('/collections/$collection/new');

/** What the form says after a save, above its fields. */
type Notice =
  | 'saved'
  | 'noChanges'
  | 'notSaved'
  | 'saveFailed'
  | 'changedElsewhere'
  | 'documentMissing'
  | 'valueTaken';

/** The form of an existing document (plan repository, ADR 0135, 0136). */
export function DocumentScreen() {
  const { collection: name, id } = editRoute.useParams();
  const search = useDocumentSearch();
  const navigate = editRoute.useNavigate();
  return (
    <WithCollection name={name}>
      {(project, collection) => (
        <Existing
          project={project}
          collection={collection}
          id={id}
          asked={search.locale}
          toLocale={(locale, replace) => {
            void navigate({ search: { locale }, replace });
          }}
        />
      )}
    </WithCollection>
  );
}

/** The form of a document that does not exist yet. */
export function NewDocumentScreen() {
  const { collection: name } = newRoute.useParams();
  const search = useNewDocumentSearch();
  const navigate = newRoute.useNavigate();
  return (
    <WithCollection name={name}>
      {(project, collection) => (
        <New
          project={project}
          collection={collection}
          asked={search.locale}
          toLocale={(locale, replace) => {
            void navigate({ search: { locale }, replace });
          }}
        />
      )}
    </WithCollection>
  );
}

/** Reads the project and finds the collection, and says so when either is not there. */
function WithCollection({
  name,
  children,
}: {
  readonly name: string;
  readonly children: (project: ProjectDescription, collection: CollectionDescription) => ReactNode;
}) {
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
  return children(project.data, collection);
}

interface ScreenProps {
  readonly project: ProjectDescription;
  readonly collection: CollectionDescription;
  /** The locale in the checked search. */
  readonly asked: string | undefined;
  /** Writes a locale into the URL; `replace` when it corrects the address. */
  readonly toLocale: (locale: string, replace: boolean) => void;
}

function New({ project, collection, asked, toLocale }: ScreenProps) {
  const locale = useContentLocale(project, asked, (right) => {
    toLocale(right, true);
  });
  return (
    <DocumentForm
      key={locale}
      project={project}
      collection={collection}
      locale={locale}
      loaded={undefined}
      toLocale={toLocale}
    />
  );
}

function Existing({ project, collection, id, asked, toLocale }: ScreenProps & { id: string }) {
  const { texts } = useSpeech();
  const locale = useContentLocale(project, asked, (right) => {
    toLocale(right, true);
  });
  const isId = DOCUMENT_ID.test(id);
  // What is no id of a document is not asked for.
  const document = useDocument(collection.name, isId ? id : undefined, locale);

  if (!isId) return <h1>{texts.documentMissing}</h1>;
  if (document.isPending) return <p role="status">{texts.loading}</p>;
  if (document.isError) {
    return (
      <div role="alert">
        <p>{texts.loadFailed}</p>
        <Button onPress={() => void document.refetch()}>{texts.tryAgain}</Button>
      </div>
    );
  }
  if (!document.data.ok) {
    return (
      <h1>{document.data.code === 'NOT_FOUND' ? texts.documentMissing : texts.requestRefused}</h1>
    );
  }
  return (
    <DocumentForm
      key={`${id} ${locale}`}
      project={project}
      collection={collection}
      locale={locale}
      loaded={document.data.value}
      toLocale={toLocale}
    />
  );
}

interface FormProps {
  readonly project: ProjectDescription;
  readonly collection: CollectionDescription;
  readonly locale: string;
  /** The document as it was read, or nothing for a new one. */
  readonly loaded: AdminDocument | undefined;
  readonly toLocale: (locale: string, replace: boolean) => void;
}

/**
 * The form, generated from the description of the collection (ADR 0128).
 *
 * - It keeps the document as it was loaded (the base, ADR 0135) and sends
 *   only what differs from it.
 * - The server judges a save (ADR 0136). The browser stops one thing: an
 *   empty field that is required on every save, on an update in the
 *   default locale.
 * - What was typed lives in memory only (ADR 0137), and leaving with
 *   unsaved changes asks first.
 */
function DocumentForm({ project, collection, locale, loaded, toLocale }: FormProps) {
  const { texts, label } = useSpeech();
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [base, setBase] = useState(loaded);
  const [values, setValues] = useState<FormValues>(() => valuesOf(loaded, collection.fields));
  const [problems, setProblems] = useState<readonly RequestProblem[]>([]);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  // Counts the answers that need the editor's eyes, so that focus moves once for each.
  const [answers, setAnswers] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);

  const baseValues = valuesOf(base, collection.fields);
  const changes = changesOf(baseValues, values);
  const dirty = Object.keys(changes).length > 0;
  const sorted = sortProblems(problems, collection.fields, locale);
  const kept = { locale };

  useBlocker({
    // The browser's own question: it is what a keyboard and a screen reader already know.
    shouldBlockFn: () => dirty && !leaving.current && !window.confirm(texts.leaveUnsaved),
    enableBeforeUnload: () => dirty && !leaving.current,
  });

  // After an answer that is not "saved", focus goes to the first field
  // with a problem, or to what the form says at its top (ADR 0139).
  useEffect(() => {
    if (answers === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-invalid] [role="spinbutton"]',
    );
    (invalid ?? top.current)?.focus();
  }, [answers]);

  const save = useMutation({
    mutationFn: () =>
      base === undefined
        ? client.create(collection.name, changes, { locale })
        : client.update(collection.name, { id: base.id, version: base._version }, changes, {
            locale,
          }),
  });

  const answer = (next: Notice, found: readonly RequestProblem[] = []): void => {
    setNotice(next);
    setProblems(found);
    if (next !== 'saved') setAnswers((count) => count + 1);
  };

  const submit = async (): Promise<void> => {
    if (save.isPending) return;
    if (base !== undefined) {
      if (!dirty) {
        answer('noChanges');
        return;
      }
      const empty = emptyRequired(collection, values, locale, project.defaultLocale);
      if (empty.length > 0) {
        answer(
          'notSaved',
          empty.map((field) => ({ field, rule: 'required', message: texts.problems.required })),
        );
        return;
      }
    }
    let outcome;
    try {
      outcome = await save.mutateAsync();
    } catch (error) {
      if (!(error instanceof SdkError)) throw error;
      answer('saveFailed');
      return;
    }
    if (outcome.ok) {
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
      if (base === undefined) {
        // The new document has an address of its own: the form moves there.
        leaving.current = true;
        void navigate({
          to: '/collections/$collection/$id',
          params: { collection: collection.name, id: outcome.value.id },
          search: kept,
          replace: true,
        });
        return;
      }
      setBase(outcome.value);
      setValues(valuesOf(outcome.value, collection.fields));
      answer('saved');
      return;
    }
    switch (outcome.code) {
      case 'VALIDATION_FAILED':
        answer('notSaved', outcome.problems);
        return;
      case 'VERSION_CONFLICT':
        answer('changedElsewhere');
        return;
      case 'NOT_FOUND':
        answer('documentMissing');
        return;
      case 'UNIQUE_VIOLATION':
        if (outcome.field === undefined) {
          answer('valueTaken');
        } else {
          answer('notSaved', [
            {
              field: outcome.field,
              ...(outcome.locale === undefined ? {} : { locale: outcome.locale }),
              rule: 'unique',
              message: texts.problems.unique,
            },
          ]);
        }
        return;
    }
  };

  /** The sentence for a problem: ours by the name of the rule, else the server's own (ADR 0136). */
  const sentenceOf = (problem: RequestProblem, field?: FieldDescription): string => {
    const rule =
      problem.rule === 'format' && field?.type === 'slug'
        ? 'formatSlug'
        : problem.rule === 'format' && field?.type === 'date'
          ? 'formatDate'
          : problem.rule;
    return Object.hasOwn(texts.problems, rule)
      ? texts.problems[rule as KnownRule]
      : problem.message;
  };

  const set = (name: string) => (value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
  };

  const title =
    collection.titleField === undefined ? '' : (baseValues[collection.titleField] ?? '');

  return (
    <>
      <h1>{base === undefined ? texts.newDocument : title === '' ? texts.untitled : title}</h1>
      <div className={styles['tools']}>
        <Link to="/collections/$collection" params={{ collection: collection.name }} search={kept}>
          {texts.backToList}
        </Link>
        {project.locales.length < 2 ? null : (
          <Picker
            label={texts.contentLocale}
            value={locale}
            options={project.locales.map((code) => ({ value: code, label: code }))}
            onChange={(chosen) => {
              writePreferences({ ...readPreferences(), contentLocale: chosen });
              toLocale(chosen, false);
            }}
          />
        )}
      </div>

      <form
        ref={form}
        className={styles['form']}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div
          ref={top}
          tabIndex={-1}
          role={notice === undefined || notice === 'saved' ? 'status' : 'alert'}
          className={notice === undefined ? undefined : styles['notice']}
        >
          {notice === undefined ? null : sorted.elsewhere.length === 0 ? (
            <p>{texts[notice]}</p>
          ) : (
            <>
              <p>{texts.problemsElsewhere}</p>
              <ul>
                {sorted.elsewhere.map((problem, index) => (
                  // A list that is replaced whole with every answer: the place is the key.
                  <li key={index}>
                    {problem.field === undefined ? null : <strong>{problem.field}: </strong>}
                    {problem.locale === undefined || problem.locale === locale ? null : (
                      <span>({problem.locale}) </span>
                    )}
                    {sentenceOf(problem)}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>

        {collection.fields.map((field) => {
          const shared = {
            label: label(field.label, field.name),
            value: values[field.name] ?? '',
            onChange: set(field.name),
            ...(isRequiredOnSave(collection, field)
              ? { requiredMark: texts.required }
              : field.required === true
                ? { requiredMark: texts.requiredToPublish }
                : {}),
            problems: (sorted.byField.get(field.name) ?? []).map((problem) =>
              sentenceOf(problem, field),
            ),
          };
          switch (field.type) {
            case 'text': {
              const hints = [
                ...(field.private ? [texts.privateField] : []),
                ...(field.maxLength === undefined
                  ? []
                  : [`${Array.from(shared.value).length} / ${field.maxLength}`]),
              ];
              return (
                <TextField
                  key={field.name}
                  {...shared}
                  multiline={field.multiline === true}
                  {...(hints.length === 0 ? {} : { description: hints.join(' ') })}
                />
              );
            }
            case 'slug':
              return <TextField key={field.name} {...shared} description={texts.slugHint} />;
            case 'enum':
              return (
                <Picker
                  key={field.name}
                  {...shared}
                  options={[
                    { value: '', label: texts.notChosen },
                    ...(field.options ?? []).map((option) => ({
                      value: option.value,
                      label: label(option.label, option.value),
                    })),
                  ]}
                />
              );
            case 'date':
              return <DateField key={field.name} {...shared} />;
          }
        })}

        <div>
          <Button type="submit" variant="primary">
            {texts.save}
          </Button>
        </div>
      </form>
    </>
  );
}
