import { createRoute, type AnyRoute } from '@tanstack/react-router';
import { InviteScreen, InviteTokenRouteScreen } from './invite-screen';
import { OperatorAdminScreen } from './operator-admin-screen';
import { SignInScreen } from './sign-in-screen';

/**
 * Composable TanStack Router route pieces for Slice 4's route tree.
 * Slice 4 owns the overall router tree and shell; call createIdentityRoutes(rootRoute)
 * to mount /invite, /invite/$token, /signin, and /admin without duplicating identity logic.
 */
export function createIdentityRoutes<TParent extends AnyRoute>(parentRoute: TParent) {
  const inviteIndexRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/invite',
    component: InviteScreen,
  });

  const inviteTokenRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/invite/$token',
    component: InviteTokenRouteScreen,
  });

  const signInRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/signin',
    component: SignInScreen,
  });

  const adminRoute = createRoute({
    getParentRoute: () => parentRoute,
    path: '/admin',
    component: OperatorAdminScreen,
  });

  return [inviteIndexRoute, inviteTokenRoute, signInRoute, adminRoute] as const;
}
