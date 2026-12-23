import { useParams } from '@tanstack/react-router';
import {
  IDENTITY_ROUTE_PATHS,
  sanitizeReturnTarget,
  type InvitationPreviewResponse,
} from '@tapjob/shared';
import { AlertCircle, Check } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset } from '../../components/ui/panel';
import {
  formatAuthErrorMessage,
  previewInvitationToken,
  startGoogleSignInRequest,
} from './api';
import { useAuthSession } from './auth-store';
import { IdentityEntryShell } from './wordmark';

export interface InviteScreenProps {
  readonly initialToken?: string;
}

type InviteLoadState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'ready'; readonly preview: InvitationPreviewResponse }
  | { readonly phase: 'error'; readonly message: string };

// Ephemeral in-memory handoff when stripping /invite/$token -> /invite from browser history.
let inMemoryInviteToken: string | null = null;

function firstNameOf(fullName: string): string {
  const first = fullName.trim().split(/\s+/)[0];
  return first !== undefined && first.length > 0 ? first : fullName;
}

function readInitialInviteContext(propToken?: string): {
  readonly token: string | null;
  readonly returnTo: string;
  readonly authError: string | null;
} {
  const params = new URLSearchParams(window.location.search);
  const returnTo = sanitizeReturnTarget(params.get('returnTo'), '/');
  const authError = formatAuthErrorMessage(params.get('authError'));

  if (propToken !== undefined && propToken.trim().length > 0) {
    const cleaned = propToken.trim();
    inMemoryInviteToken = cleaned;
    return { token: cleaned, returnTo, authError };
  }
  const fromQuery = params.get('token') ?? params.get('invite');
  if (fromQuery !== null && fromQuery.trim().length > 0) {
    const cleaned = fromQuery.trim();
    inMemoryInviteToken = cleaned;
    return { token: cleaned, returnTo, authError };
  }
  if (inMemoryInviteToken !== null) {
    return { token: inMemoryInviteToken, returnTo, authError };
  }
  return { token: null, returnTo, authError };
}

export function InviteScreen({ initialToken }: InviteScreenProps) {
  const [initial] = useState(() => readInitialInviteContext(initialToken));
  const [state, setState] = useState<InviteLoadState>({ phase: 'loading' });
  const [signInPending, setSignInPending] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(initial.authError);
  const [signOutPending, setSignOutPending] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const auth = useAuthSession(true);

  // Immediately strip the one-time invitation token and authError from the URL bar and history.
  useEffect(() => {
    if (
      window.location.pathname !== IDENTITY_ROUTE_PATHS.invite ||
      window.location.search.length > 0
    ) {
      window.history.replaceState(null, '', IDENTITY_ROUTE_PATHS.invite);
    } else if (inMemoryInviteToken !== null) {
      inMemoryInviteToken = null;
    }
  }, []);

  const loadPreview = useCallback(async (token: string | null, returnTo: string) => {
    setState({ phase: 'loading' });
    try {
      const preview = await previewInvitationToken(token ?? undefined, returnTo);
      setState({ phase: 'ready', preview });
    } catch (error) {
      setState({
        phase: 'error',
        message: error instanceof Error ? error.message : 'Unable to check this invitation link.',
      });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void previewInvitationToken(initial.token ?? undefined, initial.returnTo)
      .then((preview) => {
        if (!cancelled) {
          setState({ phase: 'ready', preview });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setState({
            phase: 'error',
            message:
              error instanceof Error ? error.message : 'Unable to check this invitation link.',
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [initial.token, initial.returnTo]);

  const effectiveReturnTo =
    state.phase === 'ready' && state.preview.returnTo !== undefined
      ? sanitizeReturnTarget(state.preview.returnTo, initial.returnTo)
      : initial.returnTo;

  const handleStartRedemption = async () => {
    if (signInPending) {
      return;
    }
    setSignInPending(true);
    setSignInError(null);
    try {
      const { authorizationUrl } = await startGoogleSignInRequest(
        initial.token !== null
          ? {
              inviteToken: initial.token,
              returnTo: effectiveReturnTo,
            }
          : {
              useInviteResume: true,
              returnTo: effectiveReturnTo,
            },
      );
      window.location.assign(authorizationUrl);
    } catch (error) {
      setSignInError(error instanceof Error ? error.message : 'Could not start Google sign-in.');
      setSignInPending(false);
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

  if (auth.isAuthenticated && auth.participant !== null) {
    return (
      <IdentityEntryShell
        footer={
          <>
            <Button asChild variant="primary">
              <a href="/">Go to Tapjob</a>
            </Button>
            <Button
              type="button"
              variant="text"
              pending={signOutPending}
              onClick={() => {
                void handleSignOut();
              }}
            >
              {signOutError !== null ? 'Retry sign out' : 'Sign out to use this invitation'}
            </Button>
          </>
        }
      >
        <div className="grid gap-2">
          <h1 className="tapjob-page-title">You’re already signed in</h1>
          <p>
            You’re signed in as{' '}
            <strong>{auth.participant.displayName ?? auth.participant.participantId}</strong>. Sign
            out first if you want to redeem an invitation for a different Google account.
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

  if (state.phase === 'loading') {
    return (
      <IdentityEntryShell
        footer={
          <Button type="button" variant="primary" pending>
            Sign in with Google
          </Button>
        }
      >
        <div className="grid gap-2">
          <h1 className="tapjob-page-title">Checking your invitation</h1>
          <p className="tapjob-supporting">Making sure this one-time link is still active.</p>
        </div>
      </IdentityEntryShell>
    );
  }

  if (state.phase === 'error') {
    return (
      <IdentityEntryShell
        footer={
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              void loadPreview(initial.token, initial.returnTo);
            }}
          >
            Try again
          </Button>
        }
      >
        <div className="grid gap-3">
          <h1 className="tapjob-page-title">Couldn’t check your invitation</h1>
          <Inset role="alert" className="grid gap-1">
            <p className="tapjob-supporting text-destructive">{state.message}</p>
          </Inset>
        </div>
      </IdentityEntryShell>
    );
  }

  if (state.preview.status !== 'valid' || state.preview.inviterDisplayName === null) {
    const titleByStatus = {
      used: 'This invitation has already been used',
      revoked: 'This invitation is no longer active',
      expired: 'This invitation has expired',
      invalid: 'This invitation link isn’t valid',
    } as const;
    const bodyByStatus = {
      used: 'Each invitation works once. If you already created your account, sign in with Google.',
      revoked:
        'The organizer cancelled this invitation. Ask them for a new link if you still need one.',
      expired: 'Ask your organizer to send you a fresh invitation link.',
      invalid:
        'Check that you opened the full link from your organizer, or sign in if you already have an account.',
    } as const;
    const statusKey = state.preview.status === 'valid' ? 'invalid' : state.preview.status;

    return (
      <IdentityEntryShell
        footer={
          <Button asChild variant="primary">
            <a href={IDENTITY_ROUTE_PATHS.signIn}>Go to sign in</a>
          </Button>
        }
      >
        <div className="grid gap-2">
          <h1 className="tapjob-page-title">{titleByStatus[statusKey]}</h1>
          <p className="tapjob-supporting">{bodyByStatus[statusKey]}</p>
        </div>
      </IdentityEntryShell>
    );
  }

  const inviterFull = state.preview.inviterDisplayName;
  const inviterFirst = firstNameOf(inviterFull);

  return (
    <IdentityEntryShell
      footer={
        <>
          <Button
            key="invite-signin-btn"
            type="button"
            variant="primary"
            pending={signInPending}
            onClick={() => {
              void handleStartRedemption();
            }}
          >
            Sign in with Google
          </Button>
          <p className="tapjob-supporting py-2 text-center">
            Signing in only tells Tapjob who you are. Tapjob can’t read your Gmail. This invitation
            is just for you and works once.
          </p>
        </>
      }
    >
      <div className="grid gap-2">
        <h1 className="tapjob-page-title">{inviterFull} invited you to Tapjob</h1>
        <p>
          Tapjob finds job openings that fit you and keeps track of every application. Nothing is
          sent to an employer unless you say so.
        </p>
      </div>

      <ul className="grid gap-1">
        <li className="flex items-start gap-2.5 py-1.5">
          <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          <span>Works on your phone. No app to install.</span>
        </li>
        <li className="flex items-start gap-2.5 py-1.5">
          <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          <span>Takes about 5 minutes to set up.</span>
        </li>
        <li className="flex items-start gap-2.5 py-1.5">
          <Check className="mt-0.5 h-5 w-5 shrink-0 text-success" aria-hidden="true" />
          <span>
            Your job search is private. {inviterFirst} can’t see your jobs, applications or answers.
          </span>
        </li>
      </ul>

      {signInError !== null ? (
        <Inset role="alert" className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <p className="tapjob-supporting text-destructive">{signInError}</p>
        </Inset>
      ) : null}
    </IdentityEntryShell>
  );
}

export function InviteTokenRouteScreen() {
  const params = useParams({ strict: false });
  const rawToken =
    'token' in params && typeof params.token === 'string' ? params.token : undefined;
  return rawToken !== undefined ? <InviteScreen initialToken={rawToken} /> : <InviteScreen />;
}
