import type { UiLanguage } from '../ui/ui-provider.tsx';

// What the admin keeps in the browser (plan repository, ADR 0137):
// preferences only, under one key with a version. **No document, no part
// of one, no list, no token.** This is the one module that touches
// `localStorage`; lint refuses it everywhere else, and refuses the other
// stores everywhere. A member is added here only with a change of ADR 0137.

export interface Preferences {
  /** The language of the interface. */
  readonly language?: UiLanguage;
  /** The locale of the content last used. */
  readonly contentLocale?: string;
}

export const PREFERENCES_KEY = 'skelacms.admin.preferences';
const VERSION = 1;

/** A locale code as a project names one: `hr`, `en`, `de-AT`. */
const LOCALE = /^[a-z]{2,3}(-[A-Z]{2})?$/;

/** The part of `Storage` this module uses, so that a test can hand in its own. */
export type PreferenceStore = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * Reads the preferences. What is read back is input like any other: a
 * value of another version, of another shape or of another type is not
 * there. Never throws, also where the browser refuses storage.
 */
export function readPreferences(store: PreferenceStore = localStorage): Preferences {
  let parsed: unknown;
  try {
    const text = store.getItem(PREFERENCES_KEY);
    if (text === null || text.length > 1000) return {};
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
  const { version, language, contentLocale } = parsed as Record<string, unknown>;
  if (version !== VERSION) return {};
  return {
    ...(language === 'en' || language === 'hr' ? { language } : {}),
    ...(typeof contentLocale === 'string' && LOCALE.test(contentLocale) ? { contentLocale } : {}),
  };
}

/** Writes the preferences, whole. Where the browser refuses storage, nothing is kept and nothing fails. */
export function writePreferences(
  preferences: Preferences,
  store: PreferenceStore = localStorage,
): void {
  const kept: Preferences = {
    ...(preferences.language === undefined ? {} : { language: preferences.language }),
    ...(preferences.contentLocale !== undefined && LOCALE.test(preferences.contentLocale)
      ? { contentLocale: preferences.contentLocale }
      : {}),
  };
  try {
    store.setItem(PREFERENCES_KEY, JSON.stringify({ version: VERSION, ...kept }));
  } catch {
    // A full or a refused store: the preference lasts for this page only.
  }
}
