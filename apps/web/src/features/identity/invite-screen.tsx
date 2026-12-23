import { useParams } from '@tanstack/react-router';
import type { InvitationPreviewResponse } from '@tapjob/shared';
import { AlertCircle, Check } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/ui/button';
import { Inset } from '../../components/ui/panel';
import { previewInvitationToken, startGoogleSignInRequest } from './api';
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

function readInitialInviteToken(propToken?: string): string | null {
  if (propToken !== undefined && propToken.trim().length > 0) {
    const cleaned = propToken.trim();
    inMemoryInviteToken = cleaned;
    return cleaned;
  }
  const params = new URLSearchParams(window.location.search);
  const fromQuery = params.get('token') ?? params.get('invite');
  if (fromQuery !== null && fromQuery.trim().length > 0) {
    const cleaned = fromQuery.trim();
    inMemoryInviteToken = cleaned;
    return cleaned;
  }
  if (inMemoryInviteToken !== null) {
    return inMemoryInviteToken;
  }
  return null;
}

export function InviteScreen({ initialToken }: InviteScreenProps) {
  const [inviteToken] = useState<string | null>(() => readInitialInviteToken(initialToken));
  const [state, setState] = useState<InviteLoadState>(() =>
    inviteToken === null
      ? {
          phase: 'ready',
          preview: { status: 'invalid', inviterDisplayName: null, expiresAt: null },
        }
      : { phase: 'loading' },
  );
  const [signInPending, setSignInPending] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const auth = useAuthSession(true);

  // Immediately strip the one-time invitation token from the URL bar and history.
  useEffect(() => {
    if (window.location.pathname !== '/invite' || window.location.search.length > 0) {
      window.history.replaceState(null, '', '/invite');
    } else if (inMemoryInviteToken !== null) {
      inMemoryInviteToken = null;
    }
  }, []);

  const loadPreview = useCallback(async (token: string) => {
    setState({ phase: 'loading' });
    try {
      const preview = await previewInvitationToken(token);
      setState({ phase: 'ready', preview });
    } catch (error) {
      setState({
        phase: 'error',
        message: error instanceof Error ? error.message : 'Unable to check this invitation link.',
      });
    }
  }, []);

  useEffect(() => {
    if (inviteToken === null) {
      return;
    }
    let cancelled = false;
    void previewInvitationToken(inviteToken)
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
  }, [inviteToken]);

  const handleStartRedemption = async () => {
    if (inviteToken === null || signInPending) {
      return;
    }
    setSignInPending(true);
    setSignInError(null);
    try {
      const { authorizationUrl } = await startGoogleSignInRequest({
        inviteToken,
        returnTo: '/',
      });
      window.location.assign(authorizationUrl);
    } catch (error) {
      setSignInError(error instanceof Error ? error.message : 'Could not start Google sign-in.');
      setSignInPending(false);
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
              onClick={() => {
                void auth.signOut();
              }}
            >
              Sign out to use this invitation
            </Button>
          </>
        }
      >
        <div className="grid gap-2">
          <h1 className="tapjob-page-title">You’re already signed in</h1>
          <p>
            You’re signed in as <strong>{auth.participant.displayName ?? auth.participant.participantId}</strong>.
            Sign out first if you want to redeem an invitation for a different Google account.
          </p>
        </div>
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
              if (inviteToken !== null) {
                void loadPreview(inviteToken);
              }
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
      revoked: 'The organizer cancelled this invitation. Ask them for a new link if you still need one.',
      expired: 'Ask your organizer to send you a fresh invitation link.',
      invalid: 'Check that you opened the full link from your organizer, or sign in if you already have an account.',
    } as const;
    const statusKey = state.preview.status === 'valid' ? 'invalid' : state.preview.status;

    return (
      <IdentityEntryShell
        footer={
          <Button asChild variant="primary">
            <a href="/signin">Go to sign in</a>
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
