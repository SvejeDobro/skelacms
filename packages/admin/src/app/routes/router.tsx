import {
  createRootRoute,
  createRoute,
  createRouter,
  redirect,
  type RouterHistory,
} from '@tanstack/react-router';

import { ADMIN_BASE_PATH } from '../../pages.ts';
import { Home, UnknownPage } from '../screens/home.tsx';
import { DocumentScreen, NewDocumentScreen } from '../screens/document.tsx';
import { ListScreen } from '../screens/list.tsx';
import { Shell } from '../screens/shell.tsx';

import { checkDocumentSearch } from './document-search.ts';
import { checkListSearch, isChecked } from './list-search.ts';

// The routes of the admin, written in code (plan repository, ADR 0133):
// no routing by files, no generated tree. A route that reads the URL has
// a check of its search parameters, and a screen reads them only through
// the route. The paths here are the pages the server answers
// (`src/pages.ts`); a test holds the two together.

const rootRoute = createRootRoute({ component: Shell, notFoundComponent: UnknownPage });

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Home });

const listRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/collections/$collection',
  validateSearch: checkListSearch,
  // The router runs the check and then lays its result over the search as
  // it was written: a parameter the check dropped is still there, in the
  // address and in what the router hands on. So an address that held
  // anything the check dropped is replaced by the corrected one, in place
  // (ADR 0133): the back button never leads to it. And a screen reads the
  // search only through `useListSearch`, which runs the check again.
  beforeLoad: ({ location, params }) => {
    const search = checkListSearch(location.search);
    if (!isChecked(location.search, search)) {
      // The router's way to change the address while a route loads: this throws.
      redirect({ to: '/collections/$collection', params, search, replace: true, throw: true });
    }
  },
  component: ListScreen,
});

const newRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/collections/$collection/new',
  validateSearch: checkDocumentSearch,
  beforeLoad: ({ location, params }) => {
    const search = checkDocumentSearch(location.search);
    if (!isChecked(location.search, search)) {
      redirect({ to: '/collections/$collection/new', params, search, replace: true, throw: true });
    }
  },
  component: NewDocumentScreen,
});

const documentRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/collections/$collection/$id',
  validateSearch: checkDocumentSearch,
  beforeLoad: ({ location, params }) => {
    const search = checkDocumentSearch(location.search);
    if (!isChecked(location.search, search)) {
      redirect({ to: '/collections/$collection/$id', params, search, replace: true, throw: true });
    }
  },
  component: DocumentScreen,
});

const routeTree = rootRoute.addChildren([homeRoute, listRoute, newRoute, documentRoute]);

/** The router of the admin. A test hands in a history of its own. */
export function createAdminRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    basepath: ADMIN_BASE_PATH,
    ...(history === undefined ? {} : { history }),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof createAdminRouter>;
  }
}
