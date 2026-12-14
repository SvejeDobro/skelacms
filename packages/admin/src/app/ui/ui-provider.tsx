import type { ReactNode } from 'react';
import { I18nProvider } from 'react-aria-components';

import './tokens.css';

/** The languages the interface has (plan repository, ADR 0138). */
export type UiLanguage = 'en' | 'hr';

/** The locale the component library formats and speaks in, for each language of ours. */
const LOCALES: Readonly<Record<UiLanguage, string>> = { en: 'en-US', hr: 'hr-HR' };

export interface UiProviderProps {
  /** The language of the interface. The texts the component library brings follow it. */
  readonly language: UiLanguage;
  readonly children: ReactNode;
}

/**
 * What every component of this layer stands in: the language of the
 * interface, handed to the component library, and the design tokens.
 * Once, at the root of the application.
 */
export function UiProvider({ language, children }: UiProviderProps) {
  return <I18nProvider locale={LOCALES[language]}>{children}</I18nProvider>;
}
