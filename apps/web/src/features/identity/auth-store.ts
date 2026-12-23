import { hookstate, useHookstate } from '@hookstate/core';
import type { AuthenticatedParticipant, AuthSessionResponse } from '@tapjob/shared';
import { useCallback, useEffect } from 'react';
import { showToast } from '../../state/ui-store';
import { fetchAuthSession, signOutSession } from './api';

export interface AuthSessionStoreState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly session: AuthSessionResponse | null;
  readonly errorMessage: string | null;
}

const initialState: AuthSessionStoreState = {
  status: 'idle',
  session: null,
  errorMessage: null,
};

const authStore = hookstate<AuthSessionStoreState>(initialState);
let inflightRefresh: Promise<AuthSessionResponse | null> | null = null;

function readSnapshot(): AuthSessionStoreState {
  const raw = authStore.get({ noproxy: true });
  return {
    status: raw.status,
    session: raw.session,
    errorMessage: raw.errorMessage,
  };
}

export function resetAuthSessionForTest(): void {
  inflightRefresh = null;
  authStore.set(initialState);
}

export function getSessionCsrfToken(): string | null {
  const current = readSnapshot().session;
  if (current?.authenticated === true) {
    return current.csrfToken;
  }
  return null;
}

export async function refreshAuthSession(): Promise<AuthSessionResponse | null> {
  if (inflightRefresh !== null) {
    return inflightRefresh;
  }
  const prev = readSnapshot();
  authStore.set({
    status: 'loading',
    session: prev.session,
    errorMessage: null,
  });

  inflightRefresh = fetchAuthSession()
    .then((session) => {
      authStore.set({
        status: 'ready',
        session,
        errorMessage: null,
      });
      return session;
    })
    .catch((error: unknown) => {
      const message =
        error instanceof Error ? error.message : 'Unable to check your sign-in status.';
      authStore.set({
        status: 'error',
        session: readSnapshot().session,
        errorMessage: message,
      });
      return null;
    })
    .finally(() => {
      inflightRefresh = null;
    });

  return inflightRefresh;
}

export async function signOutCurrentSession(): Promise<boolean> {
  const current = readSnapshot().session;
  if (current?.authenticated !== true) {
    return true;
  }
  await signOutSession(current.csrfToken);
  authStore.set({
    status: 'ready',
    session: {
      authenticated: false,
      providerMode: current.providerMode,
    },
    errorMessage: null,
  });
  showToast('Signed out.');
  return true;
}

export interface UseAuthSessionResult {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly session: AuthSessionResponse | null;
  readonly participant: AuthenticatedParticipant | null;
  readonly isAuthenticated: boolean;
  readonly error: string | null;
  readonly refresh: () => Promise<AuthSessionResponse | null>;
  readonly signOut: () => Promise<boolean>;
}

export function useAuthSession(autoLoad = true): UseAuthSessionResult {
  const state = useHookstate(authStore);
  const snapshot = state.get({ noproxy: true });
  const status = snapshot.status;
  const session = snapshot.session;
  const error = snapshot.errorMessage;

  useEffect(() => {
    if (autoLoad && status === 'idle') {
      void refreshAuthSession();
    }
  }, [autoLoad, status]);

  const refresh = useCallback(() => refreshAuthSession(), []);
  const signOut = useCallback(() => signOutCurrentSession(), []);

  return {
    status,
    session,
    participant: session?.authenticated === true ? session.participant : null,
    isAuthenticated: session?.authenticated === true,
    error,
    refresh,
    signOut,
  };
}
