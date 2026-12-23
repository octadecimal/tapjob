import { createRootRoute, createRoute, createRouter } from '@tanstack/react-router';
import { createIdentityRoutes } from './features/identity';
import { FoundationPage } from './routes/foundation-page';
import { RootLayout } from './routes/root-layout';

export const rootRoute = createRootRoute({
  component: RootLayout,
});

export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: FoundationPage,
});

const identityRoutes = createIdentityRoutes(rootRoute);

const routeTree = rootRoute.addChildren([indexRoute, ...identityRoutes]);

export const router = createRouter({
  routeTree,
  defaultPreload: 'intent',
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
