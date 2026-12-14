import type { AdminClient } from '@skelacms/sdk';
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { type RouterHistory, RouterProvider } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { AdminClientProvider } from './data/admin-client-context.tsx';
import { createAdminRouter } from './routes/router.tsx';
import { readPreferences, writePreferences } from './storage/preferences.ts';
import { TextsProvider } from './texts/texts-context.tsx';
import { chooseLanguage } from './texts/texts.ts';
import { type UiLanguage, UiProvider } from './ui/ui-provider.tsx';

export interface AppProps {
  /** The client of the admin API. */
  readonly client: AdminClient;
  /** The cache of reads, in memory. */
  readonly queryClient: QueryClient;
  /** For tests: a history that is not the one of the browser. */
  readonly history?: RouterHistory;
}

/**
 * The admin: the language of the interface, the texts, the client of the
 * admin API, the cache of its reads, and the routes.
 */
export function App({ client, queryClient, history }: AppProps) {
  const [language, setLanguageState] = useState<UiLanguage>(() =>
    chooseLanguage(readPreferences().language, navigator.languages),
  );
  const setLanguage = useCallback((next: UiLanguage) => {
    writePreferences({ ...readPreferences(), language: next });
    setLanguageState(next);
  }, []);
  // The page says which language it is in (WCAG 3.1.1): a screen reader
  // chooses its voice by it. The built page says English, the first render
  // and every change of the language say what the interface really is.
  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);
  const router = useMemo(() => createAdminRouter(history), [history]);
  return (
    <UiProvider language={language}>
      <TextsProvider language={language} setLanguage={setLanguage}>
        <QueryClientProvider client={queryClient}>
          <AdminClientProvider client={client}>
            <RouterProvider router={router} />
          </AdminClientProvider>
        </QueryClientProvider>
      </TextsProvider>
    </UiProvider>
  );
}
