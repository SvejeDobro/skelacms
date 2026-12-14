import { createAdminClient } from '@skelacms/sdk';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './app.tsx';
import { createQueryClient } from './data/query-client.ts';
import './app.css';

// The entry of the admin in the browser (plan repository, ADR 0129). The
// page is a static file: no inline script, no inline style, and nothing
// from another origin (ADR 0130). The admin API is on the origin of the
// page (ADR 0101), and the admin reaches it only through the SDK.
const root = document.getElementById('root');
if (root === null) throw new Error('The page of the admin has no root element.');

createRoot(root).render(
  <StrictMode>
    <App
      client={createAdminClient({ baseUrl: window.location.origin })}
      queryClient={createQueryClient()}
    />
  </StrictMode>,
);
