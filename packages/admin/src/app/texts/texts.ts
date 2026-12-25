import type { UiLanguage } from '../ui/ui-provider.tsx';

// The texts of the interface (plan repository, ADR 0138): one module per
// language, each a typed object with the same keys. A missing or an extra
// key is a compile error, and so is a missing plural form.

/** The categories `Intl.PluralRules` gives for cardinal numbers, per language. */
export interface PluralCategories {
  readonly en: 'one' | 'other';
  readonly hr: 'one' | 'few' | 'other';
}

/** A sentence with a number: one whole sentence per category, `{count}` where the number goes. */
export type Plural<Language extends UiLanguage> = Readonly<
  Record<PluralCategories[Language], string>
>;

export interface Texts<Language extends UiLanguage> {
  readonly appName: string;
  readonly skipToContent: string;
  readonly collections: string;
  readonly language: string;
  readonly languageNames: Readonly<Record<UiLanguage, string>>;
  readonly contentLocale: string;
  readonly loading: string;
  readonly loadFailed: string;
  readonly tryAgain: string;
  readonly chooseCollection: string;
  readonly noCollections: string;
  readonly unknownCollection: string;
  readonly unknownPage: string;
  readonly requestRefused: string;
  readonly columnTitle: string;
  readonly columnStatus: string;
  readonly columnUpdated: string;
  readonly statuses: Readonly<Record<'draft' | 'published' | 'changed', string>>;
  readonly untitled: string;
  readonly filterByTitle: string;
  readonly firstPage: string;
  readonly nextPage: string;
  readonly emptyList: string;
  readonly emptyFiltered: string;
  readonly documentsShown: Plural<Language>;
  readonly newDocument: string;
  readonly backToList: string;
  readonly save: string;
  /**
   * Beside the button that saves, in a collection without drafts that is
   * delivered (plan repository, ADR 0186): there a save is public at once.
   * It is what the button is described by, so it is read with the button.
   */
  readonly publicOnSave: string;
  readonly saved: string;
  readonly noChanges: string;
  readonly notSaved: string;
  readonly saveFailed: string;
  readonly documentMissing: string;
  readonly valueTaken: string;
  /**
   * At each field of a constraint over several fields, when another document
   * holds the same values. `{fields}` (`FIELDS`) is the list of the labels of
   * all of them: a reader at one field hears which others are in it.
   */
  readonly valuesTakenTogether: string;
  /**
   * What stands at a field that must have a value in another language of
   * the content than the one being edited (plan repository, ADR 0191).
   * `{locale}` (`LOCALE`) is that language, as the choice of the content
   * language names it: the field before the editor may be filled.
   */
  readonly requiredInLocale: string;
  readonly problemsElsewhere: string;
  readonly leaveUnsaved: string;
  readonly leaveHeading: string;
  readonly leaveYes: string;
  readonly leaveNo: string;
  readonly unpublishHeading: string;
  readonly cancel: string;
  readonly status: string;
  /** The name of the time a document was published at. */
  readonly publishedAt: string;
  readonly mergeLeft: string;
  readonly publish: string;
  readonly unpublish: string;
  readonly published: string;
  readonly unpublished: string;
  readonly notPublished: string;
  readonly publishFailed: string;
  readonly saveBeforePublish: string;
  readonly unpublishConfirm: string;
  readonly conflictUnread: string;
  readonly documentGone: string;
  readonly takenOver: string;
  readonly mergeHeading: string;
  readonly mergeIntro: string;
  readonly mergeNothingTheirs: string;
  readonly mergeOnlyTheirs: string;
  readonly mergeByMe: string;
  readonly mergeByThem: string;
  readonly mergeByBoth: string;
  readonly mergeWas: string;
  readonly mergeMine: string;
  readonly mergeTheirs: string;
  readonly mergeKeepMine: string;
  readonly mergeTakeTheirs: string;
  readonly mergeChoose: string;
  readonly mergeNotChosen: string;
  readonly mergeSave: string;
  readonly mergeContinue: string;
  readonly mergeBack: string;
  readonly emptyValue: string;
  /** Beside the label of a field the server requires on every save. */
  readonly required: string;
  /** Beside the label of a field that must have a value before the document is published. */
  readonly requiredToPublish: string;
  readonly notChosen: string;
  /** The three states of a yes-or-no field. */
  readonly notSet: string;
  readonly yes: string;
  readonly no: string;
  /** Under a private field: what "private" means for the editor. */
  readonly privateField: string;
  /** The same in a collection without drafts, where nothing is published and a save may be public at once (ADR 0186). */
  readonly privateFieldWithoutDrafts: string;
  /** Under a time: the zone it is shown and typed in, `{zone}` (`ZONE`). */
  readonly timeZoneHint: string;
  /** The same on a day the zone has two offsets: `{offset}` (`OFFSET`) is that of the value. */
  readonly timeZoneWithOffset: string;
  /** Under a time that the zone skips: `{typed}` (`TYPED`) does not exist, `{saved}` (`SAVED`) is saved. */
  readonly timeMissing: string;
  /** Under a time, in a browser that does not know the zone of the project, `{zone}`. */
  readonly timeZoneUnknown: string;
  /** Under a decimal: how it is typed. `{count}` (`COUNT`) is how many decimals it may have, `{example}` (`EXAMPLE`) one written out. */
  readonly decimalHint: string;
  /** Beside a json field that is not private: nothing inside it is left out of what is published (ADR 0151). */
  readonly jsonPublishedWhole: string;
  /** The same in a delivered collection without drafts, where a save is public at once (ADR 0186). */
  readonly jsonPublicOnSave: string;
  /** What a json field takes, and that the server writes it back in its own order (ADR 0177). */
  readonly jsonHint: string;
  /** Under a decimal that has no decimals. */
  readonly decimalWholeHint: string;
  /** The labels of the two inputs of money. `{currency}` (`CURRENCY`) is the code of the only currency of a field. */
  readonly moneyAmount: string;
  readonly moneyAmountIn: string;
  readonly moneyCurrency: string;
  /** Under a slug. `{source}` (`SOURCE`) is the label of the field the slug is made from. */
  readonly slugHint: string;
  /**
   * One sentence for each rule a write can break (ADR 0136), by the name
   * the server gives the rule. A rule that is not here is shown with the
   * server's own English sentence.
   */
  readonly problems: Readonly<Record<KnownRule, string>>;
}

/** The rules of a write the admin has a sentence for (the `WriteRule` of the core, and what the form adds). */
/** The place, in a sentence, of the label of the field a value is made from. */
export const SOURCE = '{source}';
/** The place, in a sentence, of a language of the content. */
export const LOCALE = '{locale}';
/** The place, in a sentence, of a list of labels of fields. */
export const FIELDS = '{fields}';
/** The places, in the sentences under a time, of a time zone, an offset, the time typed and the time saved. */
export const ZONE = '{zone}';
export const OFFSET = '{offset}';
export const TYPED = '{typed}';
export const SAVED = '{saved}';
/** The places, in the sentence under a decimal, of a count and of an example. */
export const COUNT = '{count}';
export const EXAMPLE = '{example}';
/** The place, in the label of an amount, of the code of its currency. */
export const CURRENCY = '{currency}';

export type KnownRule =
  | 'required'
  | 'type'
  | 'invalidText'
  | 'tooLarge'
  | 'minLength'
  | 'maxLength'
  | 'pattern'
  | 'option'
  | 'listDuplicate'
  | 'listMaxItems'
  | 'format'
  | 'formatSlug'
  | 'formatDate'
  | 'formatDatetime'
  | 'typeInteger'
  | 'formatDecimal'
  | 'scale'
  | 'precision'
  | 'moneyDecimals'
  | 'range'
  | 'unknownMember'
  | 'jsonSyntax'
  | 'jsonNumber'
  | 'jsonType'
  | 'jsonForbiddenKey'
  | 'jsonInvalidText'
  | 'jsonTooLarge'
  | 'jsonDepth'
  | 'min'
  | 'max'
  | 'generated'
  | 'readOnly'
  | 'unknownField'
  | 'forbiddenKey'
  | 'bodyForbiddenKey'
  | 'bodyDepth'
  | 'notAnObject'
  | 'locale'
  | 'version'
  | 'unique';

const LOCALES: Readonly<Record<UiLanguage, string>> = { en: 'en-US', hr: 'hr-HR' };

/** The locale `Intl` formats in, for a language of the interface. */
export function localeOf(language: UiLanguage): string {
  return LOCALES[language];
}

/**
 * The sentence for a number, in the form its language asks for. The forms
 * are whole sentences; nothing is joined from pieces.
 */
export function plural<Language extends UiLanguage>(
  language: Language,
  forms: Plural<Language>,
  count: number,
): string {
  const category = new Intl.PluralRules(localeOf(language)).select(count);
  // Every language has `other`; the type of the forms says which others it has.
  const all: Readonly<Partial<Record<Intl.LDMLPluralRule, string>>> = forms;
  const sentence = all[category] ?? all.other ?? '';
  return sentence.replace('{count}', new Intl.NumberFormat(localeOf(language)).format(count));
}

/** A list as the language of the interface writes one: "A and B", "A, B i C". */
export function formatList(language: UiLanguage, items: readonly string[]): string {
  return new Intl.ListFormat(localeOf(language), { style: 'long', type: 'conjunction' }).format(
    items,
  );
}

/**
 * The zone the admin shows times in: the time zone of the project (plan
 * repository, ADR 0152, 0163), never that of the browser, so that two
 * editors in two countries read the same time. A browser that does not
 * know the name shows UTC, and what is returned says so.
 */
export function shownZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return 'UTC';
  }
}

/**
 * A moment, as the language of the interface writes a date and a time, in
 * the time zone of the project. The zone is named beside it by the screen
 * (`shownZone`).
 */
export function formatMoment(language: UiLanguage, iso: string, timeZone: string): string {
  const moment = new Date(iso);
  if (Number.isNaN(moment.getTime())) return '';
  return new Intl.DateTimeFormat(localeOf(language), {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: shownZone(timeZone),
  }).format(moment);
}

/**
 * A label of a collection, a field or an option, from its definition (ADR
 * 0022): in the language of the interface, else in English, else the name.
 */
export function labelOf(
  label: Readonly<Record<string, string>> | undefined,
  language: UiLanguage,
  name: string,
): string {
  const own = label?.[language];
  if (own !== undefined && own !== '') return own;
  const english = label?.['en'];
  return english !== undefined && english !== '' ? english : name;
}

const LANGUAGES: readonly UiLanguage[] = ['en', 'hr'];

export function isLanguage(value: unknown): value is UiLanguage {
  return LANGUAGES.some((language) => language === value);
}

/**
 * The language of the interface: the preference, then the first language
 * of the browser that we have, then English.
 */
export function chooseLanguage(
  preference: UiLanguage | undefined,
  browser: readonly string[],
): UiLanguage {
  if (preference !== undefined) return preference;
  for (const tag of browser) {
    const primary = tag.toLowerCase().split('-')[0];
    if (isLanguage(primary)) return primary;
  }
  return 'en';
}
