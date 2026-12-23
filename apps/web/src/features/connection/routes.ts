import { createRoute, type AnyRoute } from '@tanstack/react-router';
import { CONNECTION_ROUTE_PATHS } from '@tapjob/shared';
import { ConnectScreen } from './connect-screen';
import { ConsentScreen } from './consent-screen';
import { SetupSummaryScreen } from './setup-summary-screen';

/**
 * Composable TanStack Router route pieces for Slice 4's route tree.
 * Slice 4 owns the overall router tree and shell; call createConnectionRoutes(rootRoute)
 * to mount /connect, /connect/consent, and /connect/done without duplicating connection logic.
 */
export function createConnectionRoutes<TParent extends AnyRoute>(parentRoute: TParent) {
  const connectRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: CONNECTION_ROUTE_PATHS.connect,
    component: ConnectScreen,
  });

  const consentRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: CONNECTION_ROUTE_PATHS.consent,
    component: ConsentScreen,
  });

  const summaryRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: CONNECTION_ROUTE_PATHS.summary,
    component: SetupSummaryScreen,
  });

  return [connectRoute, consentRoute, summaryRoute] as const;
}
