import type { ProjectDescription } from '@skelacms/sdk';
import { useEffect, useEffectEvent } from 'react';

import { readPreferences } from '../storage/preferences.ts';

/**
 * The locale of the content a screen shows: the one in the URL when the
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

/**
 * The locale of the content of a screen. A locale in the URL that passed
 * its pattern and that the project does not have is replaced by the one
 * the screen shows (plan repository, ADR 0143): the address and the
 * screen always say the same.
 *
 * @param asked the locale in the checked search
 * @param replace writes a locale into the URL, in place of the entry in the history
 */
export function useContentLocale(
  project: ProjectDescription,
  asked: string | undefined,
  replace: (locale: string) => void,
): string {
  const locale = contentLocaleOf(project, asked, readPreferences().contentLocale);
  const wrong = asked !== undefined && asked !== locale;
  const onWrong = useEffectEvent(replace);
  useEffect(() => {
    if (wrong) onWrong(locale);
  }, [wrong, locale]);
  return locale;
}
