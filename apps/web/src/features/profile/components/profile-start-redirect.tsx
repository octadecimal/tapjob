import { useNavigate } from '@tanstack/react-router';
import type { ProfileCurrentStep } from '@tapjob/shared';
import { useEffect } from 'react';
import { Button } from '../../../components/ui/button';
import { Panel } from '../../../components/ui/panel';
import { PROFILE_PATHS, type ProfilePath } from '../paths';
import { useProfileData } from '../state/profile-store';

function resolveResumeDestination(step: ProfileCurrentStep): ProfilePath {
  switch (step) {
    case 'name':
      return PROFILE_PATHS.startName;
    case 'resume':
      return PROFILE_PATHS.startResume;
    case 'experience':
      return PROFILE_PATHS.startExperience;
    case 'roles':
      return PROFILE_PATHS.startRoles;
    case 'location':
      return PROFILE_PATHS.startLocation;
    case 'musts':
      return PROFILE_PATHS.startMusts;
    case 'complete':
      return PROFILE_PATHS.profile;
  }
}

export function ProfileStartRedirect() {
  const navigate = useNavigate();
  const { status, data, errorMessage, reload } = useProfileData({ refreshOnMount: true });

  useEffect(() => {
    if (status === 'ready' && data !== null) {
      void navigate({
        to: resolveResumeDestination(data.profile.currentStep),
        replace: true,
      });
    }
  }, [data, navigate, status]);

  if (status === 'error') {
    return (
      <Panel role="alert" className="mx-auto grid max-w-[30rem] gap-3">
        <h1 className="tapjob-page-title">Could not load your setup</h1>
        <p className="tapjob-supporting">{errorMessage ?? 'Try again in a moment.'}</p>
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            void reload();
          }}
        >
          Try again
        </Button>
      </Panel>
    );
  }

  return (
    <Panel className="mx-auto grid max-w-[30rem] gap-3" aria-busy="true">
      <h1 className="tapjob-page-title">Opening your profile setup…</h1>
      <div className="h-12 w-full animate-pulse rounded-[12px] bg-muted" />
    </Panel>
  );
}
