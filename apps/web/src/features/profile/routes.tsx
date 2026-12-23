import { type AnyRoute, createRoute } from '@tanstack/react-router';
import type { ProfileWizardStep } from '@tapjob/shared';
import { RequireAuth } from '../identity';
import { ProfilePage } from './components/profile-page';
import { ProfileStartRedirect } from './components/profile-start-redirect';
import { WizardStepRouteView } from './components/profile-wizard-steps';
import { PROFILE_PATHS, type ProfileWizardPath, validateProfileModeSearch } from './paths';

function createWizardStepRoute<TParent extends AnyRoute, TPath extends ProfileWizardPath>(
  parentRoute: TParent,
  path: TPath,
  step: ProfileWizardStep,
) {
  return createRoute({
    getParentRoute: () => parentRoute,
    path,
    validateSearch: validateProfileModeSearch,
    component: () => (
      <RequireAuth>
        <WizardStepRouteView step={step} />
      </RequireAuth>
    ),
  });
}

export function createProfilePageRoute<TParent extends AnyRoute>(parentRoute: TParent) {
  return createRoute({
    getParentRoute: () => parentRoute,
    path: PROFILE_PATHS.profile,
    component: () => (
      <RequireAuth>
        <ProfilePage />
      </RequireAuth>
    ),
  });
}

export function createProfileWizardRoutes<TParent extends AnyRoute>(parentRoute: TParent) {
  return [
    createRoute({
      getParentRoute: () => parentRoute,
      path: PROFILE_PATHS.start,
      component: () => (
        <RequireAuth>
          <ProfileStartRedirect />
        </RequireAuth>
      ),
    }),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startName, 'name'),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startResume, 'resume'),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startExperience, 'experience'),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startRoles, 'roles'),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startLocation, 'location'),
    createWizardStepRoute(parentRoute, PROFILE_PATHS.startMusts, 'musts'),
  ] as const;
}

export function createProfileRoutes<TParent extends AnyRoute>(parentRoute: TParent) {
  return [
    createProfilePageRoute(parentRoute),
    ...createProfileWizardRoutes(parentRoute),
  ] as const;
}
