import { useState } from 'react';

import { SearchField } from './ui/search-field.tsx';
import { UiProvider } from './ui/ui-provider.tsx';

/**
 * The admin, before it has a screen: the shell, the list and the form
 * arrive with the next parts of prototype pull request 12. What is here
 * shows that the component layer is in the bundle and works under the
 * policy of the pages.
 */
export function App() {
  const [title, setTitle] = useState('');
  return (
    <UiProvider language="en">
      <main className="shell">
        <h1>skela cms</h1>
        <p>The admin is being built.</p>
        <SearchField label="Title" value={title} onChange={setTitle} />
      </main>
    </UiProvider>
  );
}
