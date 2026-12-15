import { createContext, type ReactNode, use, useMemo } from 'react';

import type { UiLanguage } from '../ui/ui-provider.tsx';

import { en } from './en.ts';
import { hr } from './hr.ts';
import { formatMoment, labelOf, type Plural, plural, type Texts } from './texts.ts';

/** What a screen writes with: the texts of the language, and the functions that follow it. */
export interface Speech {
  readonly language: UiLanguage;
  /** Changes the language of the interface, and remembers it. */
  readonly setLanguage: (language: UiLanguage) => void;
  /** The texts of the language. A sentence with a number is read through `count`. */
  readonly texts: AnyTexts;
  /** The sentence for a number, from the forms the language has. */
  readonly count: (forms: (texts: AnyTexts) => AnyPlural, count: number) => string;
  /** A moment in the time zone of the project; the screen names the zone beside it. */
  readonly moment: (iso: string, timeZone: string) => string;
  readonly label: (label: Readonly<Record<string, string>> | undefined, name: string) => string;
}

type AnyTexts = Texts<'en'> | Texts<'hr'>;
type AnyPlural = Plural<'en'> | Plural<'hr'>;

const SpeechContext = createContext<Speech | undefined>(undefined);

export interface TextsProviderProps {
  readonly language: UiLanguage;
  readonly setLanguage: (language: UiLanguage) => void;
  readonly children: ReactNode;
}

export function TextsProvider({ language, setLanguage, children }: TextsProviderProps) {
  const speech = useMemo<Speech>(() => {
    const count = (forms: (texts: AnyTexts) => AnyPlural, number: number): string =>
      // Each branch pairs a language with its own forms, which is what the types ask for.
      language === 'hr'
        ? plural('hr', forms(hr) as Plural<'hr'>, number)
        : plural('en', forms(en) as Plural<'en'>, number);
    return {
      language,
      setLanguage,
      texts: language === 'hr' ? hr : en,
      count,
      moment: (iso, timeZone) => formatMoment(language, iso, timeZone),
      label: (label, name) => labelOf(label, language, name),
    };
  }, [language, setLanguage]);
  return <SpeechContext value={speech}>{children}</SpeechContext>;
}

/** The texts and the language of the interface. Only inside `TextsProvider`. */
export function useSpeech(): Speech {
  const speech = use(SpeechContext);
  if (speech === undefined) throw new Error('useSpeech is used outside TextsProvider.');
  return speech;
}
