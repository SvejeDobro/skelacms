import type { CollectionDescription, FieldDescription } from '@skelacms/sdk';
import { useEffect, useId, useRef, useState } from 'react';

import { FORM_PARTS, withFormPart } from '../field-types/form-parts.ts';
import { useSpeech } from '../texts/texts-context.tsx';
import { shownZone } from '../texts/texts.ts';
import { Button } from '../ui/button.tsx';
import { Choice } from '../ui/choice.tsx';

import type { FormValues } from './form-state.ts';
import styles from './merge-screen.module.css';
import { type Choices, differencesOf, mergedValues, unchosen } from './merge.ts';

export interface MergeScreenProps {
  readonly collection: CollectionDescription;
  /** The locale of the content: the language of the localized texts shown here. */
  readonly locale: string;
  /** The time zone of the project: a time is shown in it, with the zone named. */
  readonly timeZone: string;
  /** The values the form was loaded with. */
  readonly base: FormValues;
  /** The values the server has now. */
  readonly theirs: FormValues;
  /** The values in the form. */
  readonly mine: FormValues;
  /** Called with the values to go on with, once the editor confirmed. Nothing was saved yet. */
  readonly onConfirm: (merged: FormValues) => void;
  /** Called when the editor goes back to the form as it was. */
  readonly onBack: () => void;
}

/**
 * What the admin proposes after a save that another save got ahead of
 * (plan repository, ADR 0135): each field that differs, who changed it,
 * and a choice where both did. It saves nothing; the editor confirms.
 */
export function MergeScreen({
  collection,
  locale,
  timeZone,
  base,
  theirs,
  mine,
  onConfirm,
  onBack,
}: MergeScreenProps) {
  const { texts, label, moment, language } = useSpeech();
  const [choices, setChoices] = useState<Choices>({});
  const [missing, setMissing] = useState<readonly string[]>([]);
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);
  const saveNote = useId();

  const differences = differencesOf(base, theirs, mine, collection.fields);
  const mineChanged = differences.some(({ by }) => by !== 'theirs');
  const theirsChanged = differences.some(({ by }) => by !== 'mine');

  // The screen takes the place of the form: focus goes to what it is (ADR 0139).
  useEffect(() => {
    heading.current?.focus();
  }, []);

  /** A value as the editor reads it: words for no value, else what the part of the type shows. */
  const shown = (field: FieldDescription, value: string): string =>
    value === ''
      ? texts.emptyValue
      : withFormPart(field, (part, one) =>
          part.shown(
            one,
            value,
            label,
            texts,
            (instant) => `${moment(instant, timeZone)} (${shownZone(timeZone)})`,
            language,
          ),
        );

  /** The language of a value that is shown, when it is content: a localized text that is not empty (WCAG 3.1.2). */
  const langOf = (field: FieldDescription, value: string): string | undefined =>
    FORM_PARTS[field.type].isLanguage && field.localized && value !== '' ? locale : undefined;

  const confirm = (): void => {
    const open = unchosen(differences, choices);
    setMissing(open);
    if (open.length > 0) {
      alert.current?.focus();
      return;
    }
    onConfirm(mergedValues(theirs, differences, choices));
  };

  return (
    <section className={styles['merge']} aria-labelledby="merge-heading">
      <h2 id="merge-heading" ref={heading} tabIndex={-1} className={styles['heading']}>
        {texts.mergeHeading}
      </h2>
      <p>
        {!theirsChanged
          ? texts.mergeNothingTheirs
          : !mineChanged
            ? texts.mergeOnlyTheirs
            : texts.mergeIntro}
      </p>
      <p ref={alert} tabIndex={-1} role="alert">
        {missing.length === 0 ? null : texts.mergeNotChosen}
      </p>

      {differences.map((difference) => {
        const field = collection.fields.find((one) => one.name === difference.name);
        if (field === undefined) return null;
        const name = label(field.label, field.name);
        if (difference.by === 'both') {
          return (
            <Choice
              key={field.name}
              label={name}
              description={`${texts.mergeByBoth} ${texts.mergeWas}: ${shown(field, difference.base)}`}
              value={Object.hasOwn(choices, field.name) ? choices[field.name] : undefined}
              options={[
                {
                  value: 'mine',
                  label: texts.mergeKeepMine,
                  text: shown(field, difference.mine),
                  ...(langOf(field, difference.mine) === undefined ? {} : { textLang: locale }),
                },
                {
                  value: 'theirs',
                  label: texts.mergeTakeTheirs,
                  text: shown(field, difference.theirs),
                  ...(langOf(field, difference.theirs) === undefined ? {} : { textLang: locale }),
                },
              ]}
              onChange={(choice) => {
                setChoices((current) => ({
                  ...current,
                  [field.name]: choice === 'mine' ? 'mine' : 'theirs',
                }));
              }}
              problems={missing.includes(field.name) ? [texts.mergeChoose] : []}
            />
          );
        }
        const byMe = difference.by === 'mine';
        return (
          <div key={field.name} className={styles['difference']}>
            <h3>{name}</h3>
            <p>{byMe ? texts.mergeByMe : texts.mergeByThem}</p>
            <dl>
              <dt>{texts.mergeWas}</dt>
              <dd lang={langOf(field, difference.base)}>{shown(field, difference.base)}</dd>
              <dt>{byMe ? texts.mergeMine : texts.mergeTheirs}</dt>
              <dd lang={langOf(field, byMe ? difference.mine : difference.theirs)}>
                {shown(field, byMe ? difference.mine : difference.theirs)}
              </dd>
            </dl>
          </div>
        );
      })}

      {/* This button saves too, and such a save is public at once (ADR 0186). */}
      {collection.delivery && mineChanged ? (
        <p id={saveNote} className={styles['saveNote']}>
          {texts.publicOnSave}
        </p>
      ) : null}
      <div className={styles['actions']}>
        <Button
          variant="primary"
          onPress={confirm}
          {...(collection.delivery && mineChanged ? { describedBy: saveNote } : {})}
        >
          {mineChanged ? texts.mergeSave : texts.mergeContinue}
        </Button>
        <Button onPress={onBack}>{texts.mergeBack}</Button>
      </div>
    </section>
  );
}
