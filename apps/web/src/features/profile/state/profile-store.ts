import { hookstate, none, useHookstate } from '@hookstate/core';
import type { ProfileResponse } from '@tapjob/shared';
import { useCallback, useEffect } from 'react';
import { fetchProfile, ProfileApiError } from '../api/profile-api';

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

export function setCachedProfileResponse(response: ProfileResponse): void {
  profileCache.set({
    status: 'ready',
    data: response,
    errorMessage: null,
    errorCode: null,
  });
}

export function resetCachedProfileResponse(): void {
  inFlightLoad = null;
  profileCache.set({
    status: 'idle',
    data: null,
    errorMessage: null,
    errorCode: null,
  });
}

export async function loadProfileFromServer(force = false): Promise<ProfileResponse> {
  const current = profileCache.get({ noproxy: true });
  if (!force && current.status === 'ready' && current.data !== null) {
    return current.data;
  }

  if (inFlightLoad !== null) {
    return inFlightLoad;
  }

  profileCache.status.set('loading');
  profileCache.errorMessage.set(null);
  profileCache.errorCode.set(null);

  const requestPromise = fetchProfile()
    .then((response) => {
      profileCache.set({
        status: 'ready',
        data: response,
        errorMessage: null,
        errorCode: null,
      });
      return response;
    })
    .catch((error: unknown) => {
      const message =
        error instanceof ProfileApiError
          ? error.message
          : 'Could not load your profile. Try again.';
      const code = error instanceof ProfileApiError ? error.code : 'UNKNOWN_ERROR';
      profileCache.merge({
        status: 'error',
        errorMessage: message,
        errorCode: code,
      });
      throw error;
    })
    .finally(() => {
      inFlightLoad = null;
    });

  inFlightLoad = requestPromise;
  return requestPromise;
}

export function useProfileData(options?: { readonly refreshOnMount?: boolean }) {
  const state = useHookstate(profileCache);
  const refreshOnMount = options?.refreshOnMount ?? false;

  const reload = useCallback(async () => {
    try {
      await loadProfileFromServer(true);
    } catch {
      // Error state is stored in profileCache.
    }
  }, []);

  useEffect(() => {
    const currentStatus = profileCache.status.get();
    if (refreshOnMount || currentStatus === 'idle') {
      void loadProfileFromServer(refreshOnMount).catch(() => {
        // Error state is reflected in hook state.
      });
    }
  }, [refreshOnMount]);

  const snapshot = state.get({ noproxy: true });
  return {
    status: snapshot.status,
    data: snapshot.data,
    errorMessage: snapshot.errorMessage,
    errorCode: snapshot.errorCode,
    reload,
    setProfileResponse: setCachedProfileResponse,
  };
}

export { none };
