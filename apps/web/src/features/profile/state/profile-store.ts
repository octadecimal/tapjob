import { hookstate, none, useHookstate } from '@hookstate/core';
import type { ProfileResponse } from '@tapjob/shared';
import { useCallback, useEffect, useRef } from 'react';
import {
  invalidateStaleSession,
  refreshSessionInBackground,
  useAuthSession,
} from '../../identity';
import {
  configureProfileUnauthorizedHandler,
  fetchProfile,
  ProfileApiError,
} from '../api/profile-api';

interface ProfileCacheState {
  readonly status: 'idle' | 'loading' | 'ready' | 'error';
  readonly data: ProfileResponse | null;
  readonly errorMessage: string | null;
  readonly errorCode: string | null;
}

const profileCache = hookstate<ProfileCacheState>({
  status: 'idle',
  data: null,
  errorMessage: null,
  errorCode: null,
});

let inFlightLoad: Promise<ProfileResponse> | null = null;
let loadGeneration = 0;

export function setCachedProfileResponse(response: ProfileResponse): void {
  profileCache.set({
    status: 'ready',
    data: response,
    errorMessage: null,
    errorCode: null,
  });
}

export function resetCachedProfileResponse(): void {
  loadGeneration += 1;
  inFlightLoad = null;
  profileCache.set({
    status: 'idle',
    data: null,
    errorMessage: null,
    errorCode: null,
  });
}

// Clear cached profile data and invalidate the stale session immediately if any profile request gets 401.
configureProfileUnauthorizedHandler((expectedGeneration) => {
  resetCachedProfileResponse();
  invalidateStaleSession(expectedGeneration);
});

export async function loadProfileFromServer(force = false): Promise<ProfileResponse> {
  const current = profileCache.get({ noproxy: true });
  if (!force && current.status === 'ready' && current.data !== null) {
    return current.data;
  }

  if (!force && inFlightLoad !== null) {
    return inFlightLoad;
  }

  if (force) {
    loadGeneration += 1;
  }
  const generation = loadGeneration;
  if (current.data === null) {
    profileCache.status.set('loading');
  }
  profileCache.errorMessage.set(null);
  profileCache.errorCode.set(null);

  const requestPromise = fetchProfile()
    .then((response) => {
      if (generation !== loadGeneration) {
        return response;
      }
      profileCache.set({
        status: 'ready',
        data: response,
        errorMessage: null,
        errorCode: null,
      });
      return response;
    })
    .catch((error: unknown) => {
      if (generation !== loadGeneration) {
        throw error;
      }
      const message =
        error instanceof ProfileApiError
          ? error.message
          : 'Could not load your profile. Try again.';
      const code = error instanceof ProfileApiError ? error.code : 'UNKNOWN_ERROR';
      if (code === 'UNAUTHORIZED') {
        resetCachedProfileResponse();
      } else if (profileCache.data.get({ noproxy: true }) === null) {
        profileCache.merge({
          status: 'error',
          errorMessage: message,
          errorCode: code,
        });
      }
      throw error;
    })
    .finally(() => {
      if (inFlightLoad === requestPromise) {
        inFlightLoad = null;
      }
    });

  inFlightLoad = requestPromise;
  return requestPromise;
}

export function useProfileData(options?: { readonly refreshOnMount?: boolean }) {
  const auth = useAuthSession(false);
  const state = useHookstate(profileCache);
  const refreshOnMount = options?.refreshOnMount ?? false;
  const activeParticipantId = auth.isAuthenticated
    ? (auth.participant?.participantId ?? null)
    : null;
  const lastMismatchSyncRef = useRef<string | null>(null);

  const reload = useCallback(async (): Promise<ProfileResponse | null> => {
    try {
      return await loadProfileFromServer(true);
    } catch {
      // Error state is stored in profileCache when no cached snapshot exists.
      return null;
    }
  }, []);

  useEffect(() => {
    const cached = profileCache.get({ noproxy: true });
    if (activeParticipantId === null) {
      lastMismatchSyncRef.current = null;
      if (cached.data !== null || cached.status !== 'idle') {
        resetCachedProfileResponse();
      }
      return;
    }

    const ownerMismatch =
      cached.data !== null && cached.data.profile.participantId !== activeParticipantId;
    if (ownerMismatch) {
      resetCachedProfileResponse();
    }

    const currentStatus = profileCache.status.get();
    if (ownerMismatch || refreshOnMount || currentStatus === 'idle') {
      void loadProfileFromServer(ownerMismatch || refreshOnMount)
        .then((fresh) => {
          // If another tab switched accounts, refresh auth state in the background
          // without transitioning auth status to 'loading'.
          if (fresh.profile.participantId !== activeParticipantId) {
            const mismatchKey = `${activeParticipantId}->${fresh.profile.participantId}`;
            if (lastMismatchSyncRef.current !== mismatchKey) {
              lastMismatchSyncRef.current = mismatchKey;
              void refreshSessionInBackground();
            }
          } else {
            lastMismatchSyncRef.current = null;
          }
        })
        .catch(() => {
          // Error state is reflected in hook state.
        });
    }
  }, [activeParticipantId, refreshOnMount]);

  const snapshot = state.get({ noproxy: true });
  const visibleData =
    activeParticipantId !== null &&
    snapshot.data?.profile.participantId === activeParticipantId
      ? snapshot.data
      : null;

  return {
    status: visibleData === null && snapshot.status === 'ready' ? 'loading' : snapshot.status,
    data: visibleData,
    errorMessage: snapshot.errorMessage,
    errorCode: snapshot.errorCode,
    reload,
    setProfileResponse: setCachedProfileResponse,
  };
}

export { none };
