import { IDENTITY_ROUTE_PATHS, sanitizeReturnTarget } from '@tapjob/shared';
import type { ReactNode } from 'react';
import { Button } from '../../components/ui/button';
import { Inset, Panel } from '../../components/ui/panel';
import { useAuthSession } from './auth-store';

export interface RequireAuthProps {
  readonly children: ReactNode;
  readonly requireOperator?: boolean;
  readonly onRedirectToSignIn?: (signInUrl: string) => void;
}

export function RequireAuth({
  children,
  requireOperator = false,
  onRedirectToSignIn,
}: RequireAuthProps) {
  const auth = useAuthSession(true);

  if (auth.status === 'idle' || auth.status === 'loading') {
    return (
      <Panel aria-busy="true" className="grid gap-3">
        <p className="tapjob-item-title">Checking your session…</p>
        <p className="tapjob-supporting">Making sure you are signed in to Tapjob.</p>
      </Panel>
    );
  }

  if (auth.status === 'error') {
    return (
      <Panel className="grid gap-4">
        <Inset role="alert" className="grid gap-1">
          <p className="tapjob-item-title text-destructive">Couldn’t check your sign-in status</p>
          <p className="tapjob-supporting">{auth.error}</p>
        </Inset>
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            void auth.refresh();
          }}
        >
          Try again
        </Button>
      </Panel>
    );
  }

  if (!auth.isAuthenticated || auth.participant === null) {
    const returnTarget = sanitizeReturnTarget(
      `${window.location.pathname}${window.location.search}`,
      '/',
    );
    const signInPath =
      returnTarget === '/'
        ? IDENTITY_ROUTE_PATHS.signIn
        : `${IDENTITY_ROUTE_PATHS.signIn}?returnTo=${encodeURIComponent(returnTarget)}`;

    return (
      <Panel className="grid gap-4">
        <header className="grid gap-1">
          <h1 className="tapjob-page-title">Sign In Required</h1>
          <p className="tapjob-supporting">Sign in with Google to open this page.</p>
        </header>
        <Button
          type="button"
          variant="primary"
          onClick={() => {
            if (onRedirectToSignIn !== undefined) {
              onRedirectToSignIn(signInPath);
            } else {
              window.location.assign(signInPath);
            }
          }}
        >
          Go to sign in
        </Button>
      </Panel>
    );
  }

  if (requireOperator && auth.participant.role !== 'operator') {
    return (
      <Panel className="grid gap-4">
        <header className="grid gap-1">
          <h1 className="tapjob-page-title">Operator Access Only</h1>
          <p className="tapjob-supporting">
            This screen is limited to the Tapjob organizer who manages invitations and accounts.
          </p>
        </header>
        <Button asChild variant="outline">
          <a href="/">Back to Tapjob</a>
        </Button>
      </Panel>
    );
  }

  return <>{children}</>;
}
