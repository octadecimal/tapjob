import { Link } from '@tanstack/react-router';
import { IDENTITY_ROUTE_PATHS } from '@tapjob/shared';
import { AlertCircle } from 'lucide-react';
import { useState } from 'react';
import { AppShell } from '../components/shell/app-shell';
import { Button } from '../components/ui/button';
import { Inset, Panel } from '../components/ui/panel';
import { useAuthSession } from '../features/identity';

export function ProfilePage() {
  const auth = useAuthSession(true);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const handleSignOut = async () => {
    if (signingOut) {
      return;
    }
    setSigningOut(true);
    setSignOutError(null);
    try {
      await auth.signOut();
      window.location.assign(IDENTITY_ROUTE_PATHS.signIn);
    } catch (error) {
      setSignOutError(
        error instanceof Error ? error.message : 'Could not sign out right now. Please try again.',
      );
    } finally {
      setSigningOut(false);
    }
  };

  const displayName = auth.participant?.displayName ?? 'Participant';
  const email = auth.session?.authenticated === true ? auth.session.email : null;
  const isOperator = auth.participant?.role === 'operator';

  return (
    <AppShell activeSection="profile">
      <header className="grid gap-1">
        <h1 tabIndex={-1} className="tapjob-page-title focus:outline-none">
          Profile
        </h1>
        <p className="tapjob-supporting">
          {email !== null ? `${displayName} · Signed in with Google as ${email}` : displayName}
        </p>
      </header>

      <Panel className="grid gap-3">
        <p className="tapjob-item-title">Profile settings</p>
        <p className="tapjob-supporting">
          Editable profile steps and saved answers compose into this route.
        </p>

        {signOutError !== null ? (
          <Inset role="alert" className="flex items-start gap-2" data-testid="profile-signout-error">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <p className="tapjob-supporting text-destructive">{signOutError}</p>
          </Inset>
        ) : null}

        <div className="flex flex-wrap gap-2">
          <Button asChild variant="primary" className="sm:w-auto">
            <Link to="/">Back to Home</Link>
          </Button>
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
    </AppShell>
  );
}
