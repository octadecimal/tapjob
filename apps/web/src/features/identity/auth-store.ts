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

export type BackgroundSessionRefreshResult =
  | {
      readonly ok: true;
      readonly authenticated: boolean;
      readonly tokenChanged: boolean;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

const initialState: AuthSessionStoreState = {
  status: 'idle',
  session: null,
  errorMessage: null,
};

const authStore = hookstate<AuthSessionStoreState>(initialState);
let inflightRefresh: Promise<AuthSessionResponse | null> | null = null;
let sessionGeneration = 0;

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
  sessionGeneration += 1;
  authStore.set(initialState);
}

export function getSessionGeneration(): number {
  return sessionGeneration;
}

export function getSessionCsrfToken(): string | null {
  const current = readSnapshot().session;
  if (current?.authenticated === true) {
    return current.csrfToken;
  }
  return null;
}

/**
 * Invalidates the shared session state after a private API 401, only when no
 * newer session has been established since the failing request started.
 */
export function invalidateStaleSession(expectedGeneration: number): boolean {
  if (expectedGeneration !== sessionGeneration) {
    return false;
  }
  const current = readSnapshot().session;
  sessionGeneration += 1;
  authStore.set({
    status: 'ready',
    session: {
      authenticated: false,
      providerMode: current?.providerMode ?? 'google',
    },
    errorMessage: null,
  });
  return true;
}

/**
 * Refreshes the session and CSRF token in the background without transitioning
 * store status to 'loading', so active screens stay mounted and preserve drafts.
 */
export async function refreshSessionInBackground(): Promise<BackgroundSessionRefreshResult> {
  const startGeneration = sessionGeneration;
  const previousCsrf = getSessionCsrfToken();

  try {
    const nextSession = await fetchAuthSession();
    // Do not overwrite a newer session established concurrently.
    if (sessionGeneration !== startGeneration) {
      const latestCsrf = getSessionCsrfToken();
      return {
        ok: true,
        authenticated: readSnapshot().session?.authenticated === true,
        tokenChanged: latestCsrf !== null && latestCsrf !== previousCsrf,
      };
    }

    sessionGeneration += 1;
    authStore.set({
      status: 'ready',
      session: nextSession,
      errorMessage: null,
    });

    if (!nextSession.authenticated) {
      return {
        ok: true,
        authenticated: false,
        tokenChanged: false,
      };
    }

    return {
      ok: true,
      authenticated: true,
      tokenChanged: nextSession.csrfToken !== previousCsrf,
    };
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : 'Unable to refresh your security token.';
    return {
      ok: false,
      message,
    };
  }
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
      sessionGeneration += 1;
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
  sessionGeneration += 1;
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
