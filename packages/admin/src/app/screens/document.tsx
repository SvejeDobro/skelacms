import {
  type AdminDocument,
  type CollectionDescription,
  type FieldDescription,
  type ProjectDescription,
  type RequestProblem,
  SdkError,
} from '@skelacms/sdk';
import { useQueryClient } from '@tanstack/react-query';
import { getRouteApi, Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { Fragment, type ReactNode, useEffect, useId, useRef, useState } from 'react';

import { useAdminClient } from '../data/admin-client-context.tsx';
import { useDocument, useProject } from '../data/queries.ts';
import type { ControlValue } from '../field-types/form-part.ts';
import { FORM_PARTS, withFormPart } from '../field-types/form-parts.ts';
import { DOCUMENT_ID } from '../routes/document-search.ts';
import { useDocumentSearch, useNewDocumentSearch } from '../routes/use-document-search.ts';
import { readPreferences, writePreferences } from '../storage/preferences.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { FIELDS, formatList, LOCALE, shownZone, SOURCE } from '../texts/texts.ts';
import type { KnownRule } from '../texts/texts.ts';
import { Button } from '../ui/button.tsx';
import { ConfirmDialog } from '../ui/confirm-dialog.tsx';
import { Picker } from '../ui/picker.tsx';

import { useContentLocale } from './content-locale.ts';
import styles from './document.module.css';
import { MergeScreen } from './merge-screen.tsx';
import {
  changesOf,
  sentOf,
  emptyRequired,
  notSendable,
  type FormValues,
  isRequiredElsewhere,
  isRequiredOnSave,
  sortProblems,
  valuesOf,
} from './form-state.ts';

const editRoute = getRouteApi('/collections/$collection/$id');
const newRoute = getRouteApi('/collections/$collection/new');

/**
 * The rules of a refusal of the whole body that the admin words itself
 * (plan repository, ADR 0179). A translation of the server's answer, not
 * a check: the browser judged nothing.
 */
const BODY_RULES: Readonly<Record<string, KnownRule>> = {
  forbiddenKey: 'bodyForbiddenKey',
  depth: 'bodyDepth',
};

/** What the form says after an action, above its fields. */
type Notice =
  | 'saved'
  | 'noChanges'
  | 'notSaved'
  | 'saveFailed'
  | 'documentMissing'
  | 'valueTaken'
  | 'published'
  | 'unpublished'
  | 'notPublished'
  | 'publishFailed'
  | 'saveBeforePublish'
  | 'conflictUnread'
  | 'documentGone'
  | 'takenOver'
  | 'mergeLeft';

/** The notices that say something went as asked: said politely, and focus stays where it is. */
const DONE: ReadonlySet<Notice> = new Set(['saved', 'published', 'unpublished', 'takenOver']);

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
 * - Publish publishes the version the form holds, and only what is saved
 *   (ADR 0085); unpublish asks first, because it takes public content away.
 * - After `VERSION_CONFLICT`, of a save or of a publish, the document is
 *   read again and `MergeScreen` proposes; nothing is saved until the
 *   editor confirms (ADR 0135).
 */
function DocumentForm({ project, collection, locale, loaded, toLocale }: FormProps) {
  const { texts, label, moment, language } = useSpeech();
  const client = useAdminClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [base, setBase] = useState(loaded);
  const [values, setValues] = useState<FormValues>(() => valuesOf(loaded, collection.fields));
  const [problems, setProblems] = useState<readonly RequestProblem[]>([]);
  const [notice, setNotice] = useState<Notice | undefined>(undefined);
  /** The document as the server has it now, while the editor looks at what changed. */
  const [theirs, setTheirs] = useState<AdminDocument | undefined>(undefined);
  // Counts the answers that need the editor's eyes, so that focus moves once for each.
  const [answers, setAnswers] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);
  const busy = useRef(false);

  const { fields } = collection;
  const baseValues = valuesOf(base, fields);
  const dirty = Object.keys(changesOf(baseValues, values)).length > 0;
  // Only a save is refused for one value of another language (ADR 0191).
  const ofSave = notice === 'notSaved';
  const sorted = sortProblems(problems, fields, locale, ofSave);
  const kept = { locale };

  // Leaving inside the admin is held until the dialog below is answered.
  // Closing the tab is the browser's own question: no page can ask its own there.
  const blocker = useBlocker({
    shouldBlockFn: () => dirty && !leaving.current,
    enableBeforeUnload: () => dirty && !leaving.current,
    withResolver: true,
  });
  const [asksUnpublish, setAsksUnpublish] = useState(false);

  // After an answer that needs the editor, focus goes to the first field
  // with a problem, or to what the form says at its top (ADR 0139).
  useEffect(() => {
    if (answers === 0) return;
    const invalid = form.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"], [data-invalid] [role="spinbutton"]',
    );
    (invalid ?? top.current)?.focus();
  }, [answers]);

  /**
   * Says how an action ended. Focus moves to it unless it went as asked
   * and the control that was pressed is still there (`toTop` says it is not).
   */
  const answer = (next: Notice, found: readonly RequestProblem[] = [], toTop = false): void => {
    setNotice(next);
    setProblems(found);
    if (toTop || !DONE.has(next)) setAnswers((count) => count + 1);
  };

  /** One request at a time. A failure on the way is said; nothing is repeated (ADR 0132). */
  const run = async <Answer,>(
    request: () => Promise<Answer>,
    failed: Notice,
  ): Promise<Answer | undefined> => {
    if (busy.current) return undefined;
    busy.current = true;
    try {
      return await request();
    } catch (error) {
      if (!(error instanceof SdkError)) throw error;
      answer(failed);
      return undefined;
    } finally {
      busy.current = false;
    }
  };

  /** A value another document holds: at its field when the server names it. */
  const taken = (
    refused: Notice,
    outcome: {
      readonly field?: string;
      readonly locale?: string;
      readonly fields?: readonly string[];
    },
  ): void => {
    // A constraint over several fields: the sentence stands at each of
    // them and names them all by their labels, so that a reader at one field
    // knows which others are in it. The rule has no sentence of its own
    // among the problems, so this one is shown as it is.
    if (outcome.fields !== undefined && outcome.fields.length > 0) {
      const message = texts.valuesTakenTogether.replace(FIELDS, () =>
        formatList(language, (outcome.fields ?? []).map(labelOfField)),
      );
      answer(
        refused,
        outcome.fields.map((field) => ({ field, rule: 'uniqueTogether', message })),
      );
      return;
    }
    if (outcome.field === undefined) {
      answer('valueTaken');
      return;
    }
    answer(refused, [
      {
        field: outcome.field,
        ...(outcome.locale === undefined ? {} : { locale: outcome.locale }),
        rule: 'unique',
        message: texts.problems.unique,
      },
    ]);
  };

  /** Reads the document as it is now and shows what changed (ADR 0135). Saves nothing. */
  const conflict = async (from: AdminDocument): Promise<void> => {
    const read = await run(
      () => client.read(collection.name, from.id, { locale }),
      'conflictUnread',
    );
    if (read === undefined) return;
    if (!read.ok) {
      answer('documentGone');
      return;
    }
    setNotice(undefined);
    setProblems([]);
    setTheirs(read.value);
  };

  /** Saves the typed values over the document they are based on. */
  const send = async (from: AdminDocument | undefined, typed: FormValues): Promise<void> => {
    const changes = changesOf(valuesOf(from, fields), typed);
    if (from !== undefined && Object.keys(changes).length === 0) {
      answer('noChanges');
      return;
    }
    const empty = emptyRequired(
      collection,
      typed,
      locale,
      project.defaultLocale,
      from === undefined ? 'create' : 'update',
    );
    if (empty.length > 0) {
      answer(
        'notSaved',
        empty.map((field) => ({ field, rule: 'required', message: texts.problems.required })),
      );
      return;
    }
    // A text that is no value of its field, where a guess of what was meant
    // would be saved as another value (ADR 0166): said at the field, and nothing is sent.
    const unsendable = notSendable(changes, fields);
    if (unsendable.length > 0) {
      answer(
        'notSaved',
        unsendable.map(({ field, rule, at }) => ({
          field,
          // Where in the value, as the server says it (ADR 0170).
          fieldPath: [field, ...at] as const,
          rule,
          message: texts.problems[rule],
        })),
      );
      return;
    }
    const outcome = await run(
      () =>
        from === undefined
          ? client.create(collection.name, sentOf(changes, fields), { locale })
          : client.update(
              collection.name,
              { id: from.id, version: from._version },
              sentOf(changes, fields),
              { locale },
            ),
      'saveFailed',
    );
    if (outcome === undefined) return;
    if (outcome.ok) {
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
      if (from === undefined) {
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
      setValues(valuesOf(outcome.value, fields));
      answer('saved');
      return;
    }
    switch (outcome.code) {
      case 'VALIDATION_FAILED':
        answer('notSaved', outcome.problems);
        return;
      case 'VERSION_CONFLICT':
        // Only an update names a version.
        if (from !== undefined) await conflict(from);
        return;
      case 'NOT_FOUND':
        answer('documentMissing');
        return;
      case 'UNIQUE_VIOLATION':
        taken('notSaved', outcome);
        return;
    }
  };

  /** Publishes the version the form holds. What is typed and not saved is not published. */
  const publish = async (): Promise<void> => {
    if (base === undefined) return;
    if (dirty) {
      answer('saveBeforePublish');
      return;
    }
    const outcome = await run(
      () => client.publish(collection.name, { id: base.id, version: base._version }, { locale }),
      'publishFailed',
    );
    if (outcome === undefined) return;
    if (outcome.ok) {
      void queryClient.invalidateQueries({ queryKey: ['documents'] });
      setBase(outcome.value);
      setValues(valuesOf(outcome.value, fields));
      answer('published');
      return;
    }
    switch (outcome.code) {
      case 'VALIDATION_FAILED':
        answer('notPublished', outcome.problems);
        return;
      case 'VERSION_CONFLICT':
        await conflict(base);
        return;
      case 'NOT_FOUND':
        answer('documentMissing');
        return;
      case 'UNIQUE_VIOLATION':
        taken('notPublished', outcome);
        return;
    }
  };

  /** Takes away what is published. It names no version, and what is typed stays as it is. */
  const unpublish = async (): Promise<void> => {
    if (base === undefined) return;
    const outcome = await run(
      () => client.unpublish(collection.name, base.id, { locale }),
      'publishFailed',
    );
    if (outcome === undefined) return;
    if (!outcome.ok) {
      if (outcome.code === 'NOT_FOUND') answer('documentMissing');
      else answer('publishFailed', outcome.problems);
      return;
    }
    void queryClient.invalidateQueries({ queryKey: ['documents'] });
    // Only the status is taken from the answer: the base of the form stays
    // the version it was loaded with, whatever the server has by now.
    const { _status: status, _publishedAt: publishedAt } = outcome.value;
    setBase({
      ...base,
      ...(status === undefined ? {} : { _status: status }),
      ...(publishedAt === undefined ? {} : { _publishedAt: publishedAt }),
    });
    answer('unpublished', [], true);
  };

  // A field that is not in the description is named as it is written.
  const labelOfField = (name: string): string =>
    label(fields.find((field) => field.name === name)?.label, name);

  /** The sentence for a problem: ours by the name of the rule, else the server's own (ADR 0136). */
  const sentenceOf = (problem: RequestProblem, field?: FieldDescription): string => {
    // A value that is missing in another language than the one on the
    // screen: the sentence names that language, since the field here may
    // be filled (ADR 0191).
    if (field !== undefined && ofSave && isRequiredElsewhere(problem, locale)) {
      return texts.requiredInLocale.replaceAll(LOCALE, () => problem.locale ?? '');
    }
    // A rule that reads differently for a type, the part of the type names (ADR 0146).
    const rule =
      field === undefined
        ? problem.path === 'body' && Object.hasOwn(BODY_RULES, problem.rule)
          ? (BODY_RULES[problem.rule] ?? problem.rule)
          : problem.rule
        : FORM_PARTS[field.type].ruleOf(problem.rule);
    if (!Object.hasOwn(texts.problems, rule)) return problem.message;
    const sentence = texts.problems[rule as KnownRule];
    if (!sentence.includes(SOURCE)) return sentence;
    // A sentence that names the field a value is made from is put together
    // here, from the description of the field: the server is not asked.
    // Where no source is known, the words of the server stand.
    const source =
      field === undefined ? undefined : withFormPart(field, (part, one) => part.madeFrom(one));
    return source === undefined
      ? problem.message
      : sentence.replace(SOURCE, () => labelOfField(source));
  };

  const set = (name: string) => (value: string) => {
    setValues((current) => ({ ...current, [name]: value }));
  };

  const title =
    collection.titleField === undefined ? '' : (baseValues[collection.titleField] ?? '');
  const titleIsLocalized =
    fields.find((field) => field.name === collection.titleField)?.localized === true;
  const status = collection.drafts ? base?._status : undefined;
  const saveNote = useId();
  const publishedAt = base?._publishedAt ?? undefined;

  return (
    <>
      {/* A localized title is content, in the locale being edited (WCAG 3.1.2); the other two are texts of the interface. */}
      <h1 lang={base !== undefined && title !== '' && titleIsLocalized ? locale : undefined}>
        {base === undefined ? texts.newDocument : title === '' ? texts.untitled : title}
      </h1>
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
      {status === undefined ? null : (
        <dl className={styles['status']}>
          <dt>{texts.status}</dt>
          <dd>{texts.statuses[status]}</dd>
          {publishedAt === undefined ? null : (
            <>
              <dt>{texts.publishedAt}</dt>
              <dd>
                <time dateTime={publishedAt}>{moment(publishedAt, project.timeZone)}</time> (
                {shownZone(project.timeZone)})
              </dd>
            </>
          )}
        </dl>
      )}

      {theirs === undefined || base === undefined ? null : (
        <MergeScreen
          collection={collection}
          locale={locale}
          timeZone={project.timeZone}
          base={baseValues}
          theirs={valuesOf(theirs, fields)}
          mine={values}
          onConfirm={(merged) => {
            // The editor has seen the current version: it is the base from here on.
            setTheirs(undefined);
            setBase(theirs);
            setValues(merged);
            if (Object.keys(changesOf(valuesOf(theirs, fields), merged)).length === 0) {
              answer('takenOver', [], true);
              return;
            }
            void send(theirs, merged);
          }}
          onBack={() => {
            setTheirs(undefined);
            answer('mergeLeft');
          }}
        />
      )}

      <form
        ref={form}
        className={styles['form']}
        hidden={theirs !== undefined}
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void send(base, values);
        }}
      >
        <div
          ref={top}
          tabIndex={-1}
          role={notice === undefined || DONE.has(notice) ? 'status' : 'alert'}
          className={notice === undefined ? undefined : styles['notice']}
        >
          {notice === undefined ? null : <p>{texts[notice]}</p>}
          {sorted.elsewhere.length === 0 ? null : (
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

        {fields.map((field) => {
          const placed = (sorted.byField.get(field.name) ?? []).map((problem) => ({
            // The path of a problem starts with the name of its field.
            at: (problem.fieldPath ?? []).slice(1),
            sentence: sentenceOf(problem, field),
          }));
          const shared: ControlValue = {
            label: label(field.label, field.name),
            value: values[field.name] ?? '',
            saved: baseValues[field.name] ?? '',
            onChange: set(field.name),
            ...(isRequiredOnSave(collection, field)
              ? { requiredMark: texts.required }
              : field.required === true
                ? { requiredMark: texts.requiredToPublish }
                : {}),
            placed,
          };
          // The control of a type is in the part of the type (ADR 0146).
          return (
            <Fragment key={field.name}>
              {withFormPart(field, (part, one) =>
                part.control({
                  field: one,
                  shared,
                  privateNote: collection.drafts
                    ? texts.privateField
                    : texts.privateFieldWithoutDrafts,
                  locale,
                  timeZone: project.timeZone,
                  texts,
                  language,
                  label,
                  labelOfField,
                }),
              )}
            </Fragment>
          );
        })}

        {/* A save of such a collection is public at once (ADR 0186): said where
            the save is, and what the button is described by. */}
        {collection.delivery ? (
          <p id={saveNote} className={styles['saveNote']}>
            {texts.publicOnSave}
          </p>
        ) : null}
        <div className={styles['actions']}>
          <Button
            type="submit"
            variant="primary"
            {...(collection.delivery ? { describedBy: saveNote } : {})}
          >
            {texts.save}
          </Button>
          {status === undefined ? null : (
            <Button onPress={() => void publish()}>{texts.publish}</Button>
          )}
          {status === undefined || status === 'draft' ? null : (
            <Button
              onPress={() => {
                setAsksUnpublish(true);
              }}
            >
              {texts.unpublish}
            </Button>
          )}
        </div>
      </form>

      <ConfirmDialog
        isOpen={blocker.status === 'blocked'}
        heading={texts.leaveHeading}
        text={texts.leaveUnsaved}
        confirm={texts.leaveYes}
        cancel={texts.leaveNo}
        onConfirm={() => blocker.proceed?.()}
        onCancel={() => blocker.reset?.()}
      />
      <ConfirmDialog
        isOpen={asksUnpublish}
        heading={texts.unpublishHeading}
        text={texts.unpublishConfirm}
        confirm={texts.unpublish}
        cancel={texts.cancel}
        onConfirm={() => {
          setAsksUnpublish(false);
          void unpublish();
        }}
        onCancel={() => {
          setAsksUnpublish(false);
        }}
      />
    </>
  );
}
