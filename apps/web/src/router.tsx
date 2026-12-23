import { createRootRoute, createRoute, createRouter, Link } from '@tanstack/react-router';
import {
  applicationsFilterSchema,
  openingsFilterSchema,
  recordIdSchema,
} from '@tapjob/shared';
import { AppShell } from './components/shell/app-shell';
import { Button } from './components/ui/button';
import { Panel } from './components/ui/panel';
import { createIdentityRoutes, RequireAuth } from './features/identity';
import { ApplicationsWorkspace } from './routes/applications-page';
import { FoundationPage } from './routes/foundation-page';
import { HomePage } from './routes/home-page';
import { NeedsYouPage } from './routes/needs-you-page';
import { OpeningsPage } from './routes/openings-page';
import { ProfilePage } from './routes/profile-page';
import { RootLayout } from './routes/root-layout';

export const rootRoute = createRootRoute({
  component: RootLayout,
});

export const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: function HomeRouteComponent() {
    return (
      <RequireAuth>
        <HomePage />
      </RequireAuth>
    );
  },
});

export const needsYouRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/needs-you',
  component: function NeedsYouRouteComponent() {
    return (
      <RequireAuth>
        <NeedsYouPage />
      </RequireAuth>
    );
  },
});

export const applicationsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/applications',
  validateSearch: (search: Record<string, unknown>) => applicationsFilterSchema.parse(search),
  component: function ApplicationsRouteComponent() {
    const { group } = applicationsRoute.useSearch();
    return (
      <RequireAuth>
        <ApplicationsWorkspace group={group} />
      </RequireAuth>
    );
  },
});

export const applicationDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/applications/$recordId',
  component: function ApplicationDetailRouteComponent() {
    const { recordId } = applicationDetailRoute.useParams();
    const parsed = recordIdSchema.safeParse(recordId);
    if (!parsed.success) {
      return (
        <RequireAuth>
          <AppShell activeSection="applications">
            <Panel role="alert" className="grid gap-3">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Application Not Found
              </h1>
              <p className="tapjob-supporting">
                That application reference is not valid. Check Your Applications to open an item.
              </p>
              <div>
                <Button asChild variant="primary" className="sm:w-auto">
                  <Link to="/applications" search={{ group: 'all' }}>
                    Back to Applications
                  </Link>
                </Button>
              </div>
            </Panel>
          </AppShell>
        </RequireAuth>
      );
    }
    return (
      <RequireAuth>
        <ApplicationsWorkspace group="all" selectedRecordId={parsed.data} />
      </RequireAuth>
    );
  },
});

export const openingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/openings',
  validateSearch: (search: Record<string, unknown>) => openingsFilterSchema.parse(search),
  component: function OpeningsRouteComponent() {
    const { filter } = openingsRoute.useSearch();
    return (
      <RequireAuth>
        <OpeningsPage filter={filter} />
      </RequireAuth>
    );
  },
});

export const profileRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/profile',
  component: function ProfileRouteComponent() {
    return (
      <RequireAuth>
        <ProfilePage />
      </RequireAuth>
    );
  },
});

export const statusRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/status',
  component: function StatusRouteComponent() {
    return (
      <div className="mx-auto w-full max-w-[40rem] px-4 pt-5 pb-10">
        <FoundationPage />
      </div>
    );
  },
});

const identityRoutes = createIdentityRoutes(rootRoute);

const routeTree = rootRoute.addChildren([
  homeRoute,
  needsYouRoute,
  applicationsRoute,
  applicationDetailRoute,
  openingsRoute,
  profileRoute,
  statusRoute,
  ...identityRoutes,
]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
