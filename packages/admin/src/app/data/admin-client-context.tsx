import type { AdminClient } from '@skelacms/sdk';
import { createContext, type ReactNode, use } from 'react';

const AdminClientContext = createContext<AdminClient | undefined>(undefined);

/** Hands the client of the admin API to the screens. A test hands in its own. */
export function AdminClientProvider({
  client,
  children,
}: {
  readonly client: AdminClient;
  readonly children: ReactNode;
}) {
  return <AdminClientContext value={client}>{children}</AdminClientContext>;
}

/** The client of the admin API (ADR 0134). The admin reaches the server through it and through nothing else. */
export function useAdminClient(): AdminClient {
  const client = use(AdminClientContext);
  if (client === undefined) throw new Error('useAdminClient is used outside AdminClientProvider.');
  return client;
}
