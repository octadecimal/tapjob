import { IDENTITY_ROUTE_PATHS, sanitizeReturnTarget } from '@tapjob/shared';
import { AlertCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset } from '../../components/ui/panel';
import { formatAuthErrorMessage, startGoogleSignInRequest } from './api';
import { useAuthSession } from './auth-store';
import { IdentityEntryShell } from './wordmark';

export interface SignInScreenProps {
  readonly returnTo?: string;
}

function readInitialSignInParams(propReturnTo?: string): {
  readonly returnTo: string;
  readonly authError: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const returnTo = sanitizeReturnTarget(propReturnTo ?? params.get('returnTo'), '/');
  const authError = formatAuthErrorMessage(params.get('authError'));
  return { returnTo, authError };
}

export function SignInScreen({ returnTo: propReturnTo }: SignInScreenProps) {
  const [initial] = useState(() => readInitialSignInParams(propReturnTo));
  const [errorMessage, setErrorMessage] = useState<string | null>(initial.authError);
  const [pending, setPending] = useState(false);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const auth = useAuthSession(true);

  // Strip authError or any stray OAuth query params from browser history once read,
  // while keeping the validated internal returnTo across cancel/retry/refresh.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('authError') || params.has('code') || params.has('state')) {
      const nextUrl =
        initial.returnTo === '/'
          ? IDENTITY_ROUTE_PATHS.signIn
          : `${IDENTITY_ROUTE_PATHS.signIn}?returnTo=${encodeURIComponent(initial.returnTo)}`;
      window.history.replaceState(null, '', nextUrl);
    }
  }, [initial.returnTo]);

  const handleSignIn = async () => {
    if (pending) {
      return;
    }
    setPending(true);
    setErrorMessage(null);
    try {
      const { authorizationUrl } = await startGoogleSignInRequest({
        returnTo: initial.returnTo,
      });
      window.location.assign(authorizationUrl);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Could not start Google sign-in.');
      setPending(false);
    }
  };

  const handleSignOut = async () => {
    if (signOutPending) {
      return;
    }
    setSignOutPending(true);
    setSignOutError(null);
    try {
      await auth.signOut();
    } catch (error) {
      setSignOutError(error instanceof Error ? error.message : 'Could not sign out right now.');
    } finally {
      setSignOutPending(false);
    }
  };

  if (auth.session?.authenticated === true) {
    const participant = auth.session.participant;
    return (
      <IdentityEntryShell
        footer={
          <>
            <Button asChild variant="primary">
              <a href={initial.returnTo}>Continue to Tapjob</a>
            </Button>
            {participant.role === 'operator' ? (
              <Button asChild variant="outline">
                <a href={IDENTITY_ROUTE_PATHS.admin}>Accounts and Invitations</a>
              </Button>
            ) : null}
            <Button
              type="button"
              variant="text"
              pending={signOutPending}
              onClick={() => {
                void handleSignOut();
              }}
            >
              {signOutError !== null ? 'Retry sign out' : 'Sign out'}
            </Button>
          </>
        }
      >
        <div className="grid gap-2">
          <h1 className="tapjob-page-title">Signed in</h1>
          <p>
            You’re signed in as{' '}
            <strong>{participant.displayName ?? auth.session.email}</strong> ({auth.session.email}).
          </p>
        </div>

        {signOutError !== null ? (
          <Inset role="alert" className="flex items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
            <p className="tapjob-supporting text-destructive">{signOutError}</p>
          </Inset>
        ) : null}
      </IdentityEntryShell>
    );
  }

  return (
    <IdentityEntryShell
      footer={
        <>
          <Button
            type="button"
            variant="primary"
            pending={pending}
            onClick={() => {
              void handleSignIn();
            }}
          >
            Sign in with Google
          </Button>
          <p className="tapjob-supporting py-2 text-center">
            New to Tapjob? You need an invitation link to start.
          </p>
        </>
      }
    >
      <div className="grid gap-2">
        <h1 className="tapjob-page-title">Welcome back</h1>
        <p>Sign in to see your openings and applications.</p>
      </div>

      {errorMessage !== null ? (
        <Inset role="alert" className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <p className="tapjob-supporting text-destructive">{errorMessage}</p>
        </Inset>
      ) : null}
    </IdentityEntryShell>
  );
}
