import { Link } from '@tanstack/react-router';
import {
  formatByteSize,
  IDENTITY_ROUTE_PATHS,
  RELOCATION_SUMMARY_LABELS,
  WORKPLACE_MODE_LABELS,
  type ParticipantProfile,
} from '@tapjob/shared';
import { AlertCircle, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '../../../components/shell/app-shell';
import { Button } from '../../../components/ui/button';
import { Inset, Panel } from '../../../components/ui/panel';
import { ThemeModeSelector } from '../../../components/ui/theme-toggle';
import { useAuthSession } from '../../identity';
import { PROFILE_PATHS, type ProfileWizardPath } from '../paths';
import { resetCachedProfileResponse, useProfileData } from '../state/profile-store';

function formatWhereSummary(profile: ParticipantProfile): string {
  const parts: string[] = [];
  if (profile.location.trim().length > 0) {
    parts.push(profile.location.trim());
  }
  for (const mode of profile.workplaceModes) {
    parts.push(WORKPLACE_MODE_LABELS[mode]);
  }
  if (profile.relocation !== null) {
    parts.push(RELOCATION_SUMMARY_LABELS[profile.relocation]);
  }
  return parts.length > 0 ? parts.join(' · ') : 'Not added yet';
}

interface EditableProfileRowProps {
  readonly label: string;
  readonly value: string;
  readonly to: ProfileWizardPath;
  readonly testId: string;
}

function EditableProfileRow({ label, value, to, testId }: EditableProfileRowProps) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5 min-h-[44px]">
      <div className="grid flex-1 min-w-0 gap-0.5">
        <span className="tapjob-supporting">{label}</span>
        <span data-testid={testId} className="break-words text-foreground">
          {value}
        </span>
      </div>
      <Button asChild variant="outline" size="sm">
        <Link to={to} search={{ mode: 'edit' }} className="!text-foreground">
          Edit<span className="sr-only"> {label}</span>
        </Link>
      </Button>
    </div>
  );
}

function AppearancePanel() {
  return (
    <section aria-labelledby="profile-appearance-heading" className="grid gap-3">
      <h2
        id="profile-appearance-heading"
        className="-mb-1 text-[0.875rem] font-semibold text-muted-foreground"
      >
        Appearance
      </h2>
      <Panel className="grid gap-3">
        <p className="tapjob-supporting">Choose how Tapjob looks on this device.</p>
        <ThemeModeSelector />
      </Panel>
    </section>
  );
}

function AccountAccessPanel() {
  const auth = useAuthSession(false);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const email = auth.session?.authenticated === true ? auth.session.email : null;
  const isOperator = auth.participant?.role === 'operator';

  const handleSignOut = async () => {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    setSignOutError(null);
    try {
      await auth.signOut();
      resetCachedProfileResponse();
      window.location.assign(IDENTITY_ROUTE_PATHS.signIn);
    } catch (error) {
      setSignOutError(
        error instanceof Error ? error.message : 'Could not sign out right now. Please try again.',
      );
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <section aria-label="Account" className="grid gap-3">
      <h2 className="-mb-1 text-[0.875rem] font-semibold text-muted-foreground">Account</h2>
      <Panel className="grid gap-3">
        {email !== null ? (
          <p className="tapjob-supporting">Signed in with Google as {email}</p>
        ) : null}

        {signOutError !== null ? (
          <Inset
            role="alert"
            className="flex items-start gap-2"
            data-testid="profile-signout-error"
          >
            <AlertCircle
              className="mt-0.5 h-4 w-4 shrink-0 text-destructive"
              aria-hidden="true"
            />
            <p className="tapjob-supporting text-destructive">{signOutError}</p>
          </Inset>
        ) : null}

        <div className="flex flex-wrap gap-2">
          {isOperator ? (
            <Button asChild variant="outline" size="sm">
              <a href={IDENTITY_ROUTE_PATHS.admin}>Accounts and Invitations</a>
            </Button>
          ) : null}
          <Button asChild variant="outline" size="sm">
            <Link to="/status">Service Status</Link>
          </Button>
          <Button
            type="button"
            variant="text"
            size="sm"
            pending={signingOut}
            onClick={() => {
              void handleSignOut();
            }}
          >
            {signOutError !== null ? 'Retry sign out' : 'Sign out'}
          </Button>
        </div>
      </Panel>
    </section>
  );
}

export function ProfilePage() {
  const { status, data, errorMessage, reload } = useProfileData({ refreshOnMount: true });

  if (data === null) {
    if (status === 'error') {
      return (
        <AppShell activeSection="profile">
          <div className="grid gap-4">
            <header className="grid gap-1">
              <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
                Profile
              </h1>
            </header>
            <Panel role="alert" className="grid gap-3">
              <p className="tapjob-item-title text-destructive">Could not load your profile</p>
              <p className="tapjob-supporting">{errorMessage ?? 'Try again in a moment.'}</p>
              <div>
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() => {
                    void reload();
                  }}
                >
                  Try again
                </Button>
              </div>
            </Panel>
            <AppearancePanel />
            <AccountAccessPanel />
          </div>
        </AppShell>
      );
    }

    return (
      <AppShell activeSection="profile">
        <div className="grid gap-4" aria-busy="true">
          <header className="grid gap-1">
            <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
              Profile
            </h1>
          </header>
          <Panel className="grid gap-3">
            <div className="h-5 w-32 animate-pulse rounded bg-muted" />
            <div className="h-10 w-full animate-pulse rounded bg-muted" />
            <div className="h-10 w-full animate-pulse rounded bg-muted" />
          </Panel>
          <AppearancePanel />
          <AccountAccessPanel />
        </div>
      </AppShell>
    );
  }

  const { profile, account } = data;
  const headerSubtitleParts: string[] = [];
  if (profile.firstName.trim().length > 0) {
    headerSubtitleParts.push(profile.firstName.trim());
  } else if (account.displayName !== null && account.displayName.trim().length > 0) {
    headerSubtitleParts.push(account.displayName.trim());
  }
  if (account.email !== null) {
    headerSubtitleParts.push(`Signed in with Google as ${account.email}`);
  }

  const resumeSummary =
    profile.resume !== null
      ? `${profile.resume.fileName} (${formatByteSize(profile.resume.byteSize)})`
      : 'Not added yet';

  return (
    <AppShell activeSection="profile">
      <div className="grid gap-4">
        <header className="grid gap-1">
          <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
            Profile
          </h1>
          {headerSubtitleParts.length > 0 ? (
            <p className="tapjob-supporting">{headerSubtitleParts.join(' · ')}</p>
          ) : null}
        </header>

        {profile.setupCompletedAt === null ? (
          <Panel className="grid gap-3">
            <div className="grid gap-1">
              <h2 className="tapjob-section-title">Finish Setting Up Your Profile</h2>
              <p className="tapjob-supporting">
                Pick up where you left off so Tapjob knows what jobs fit you.
              </p>
            </div>
            <Button asChild variant="primary">
              <Link to={PROFILE_PATHS.start} className="!text-primary-foreground">
                {profile.completedSteps.length > 0 ? 'Continue setup' : 'Start setup'}
              </Link>
            </Button>
          </Panel>
        ) : null}

        <h2 className="-mb-2 text-[0.875rem] font-semibold text-muted-foreground">
          What Tapjob Looks For
        </h2>

        <section
          aria-label="What Tapjob Looks For"
          className="divide-y divide-border overflow-hidden rounded-[16px] border border-border bg-card"
        >
          <EditableProfileRow
            label="Name"
            value={profile.firstName.trim().length > 0 ? profile.firstName : 'Not added yet'}
            to={PROFILE_PATHS.startName}
            testId="profile-summary-name"
          />
          <EditableProfileRow
            label="Résumé"
            value={resumeSummary}
            to={PROFILE_PATHS.startResume}
            testId="profile-summary-resume"
          />
          <EditableProfileRow
            label="Work history"
            value={
              profile.experienceSummary.trim().length > 0
                ? profile.experienceSummary
                : 'Not added yet'
            }
            to={PROFILE_PATHS.startExperience}
            testId="profile-summary-experience"
          />
          <EditableProfileRow
            label="Jobs"
            value={
              profile.desiredRoles.trim().length > 0
                ? profile.desiredRoles
                : 'Matched to your experience'
            }
            to={PROFILE_PATHS.startRoles}
            testId="profile-summary-roles"
          />
          <EditableProfileRow
            label="Where"
            value={formatWhereSummary(profile)}
            to={PROFILE_PATHS.startLocation}
            testId="profile-summary-location"
          />
          <EditableProfileRow
            label="Must-haves"
            value={profile.mustHaves.length > 0 ? profile.mustHaves.join(' · ') : 'None'}
            to={PROFILE_PATHS.startMusts}
            testId="profile-summary-musts"
          />
        </section>

        <section
          aria-label="Saved Answers"
          className="overflow-hidden rounded-[16px] border border-border bg-card"
        >
          <Link
            to="/answers"
            data-testid="profile-saved-answers-link"
            className="tapjob-interactive flex min-h-[44px] w-full items-center gap-3 px-4 py-3.5 text-foreground no-underline hover:bg-muted"
          >
            <span className="grid flex-1 min-w-0 gap-0.5">
              <span className="tapjob-item-title text-foreground">Saved Answers</span>
              <span className="tapjob-supporting">
                Review, edit, or delete answers kept from applications
              </span>
            </span>
            <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
          </Link>
        </section>

        <AppearancePanel />

        <AccountAccessPanel />
      </div>
    </AppShell>
  );
}
