import { parseOperationKey } from '@tapjob/shared';
import { describe, expect, it } from 'vitest';
import {
  fetchOpenings,
  OpeningsApiError,
  searchControlledCatalog,
} from './api';

describe('Openings web API client', () => {
  it('fetches relative /api/openings with credentials: same-origin and cache: no-store', async () => {
    let requestedUrl = '';
    let capturedInit: RequestInit | undefined;

    const result = await fetchOpenings('check_first', {
      fetchImpl: (url, init) => {
        requestedUrl = url;
        capturedInit = init;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              filter: 'check_first',
              openings: [],
              dismissedCount: 0,
              readyCount: 0,
              checkFirstCount: 0,
              lastSearchedAt: null,
              profileSetupComplete: false,
              profile: null,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      },
    });

    expect(requestedUrl).toBe('/api/openings?filter=check_first');
    expect(capturedInit?.credentials).toBe('same-origin');
    expect(capturedInit?.cache).toBe('no-store');
    expect(result.profileSetupComplete).toBe(false);
    expect(result.profile).toBeNull();
  });

  it('attaches X-Tapjob-CSRF on POST mutations, notifies onUnauthorized on 401, and handles rotated CSRF 403 without auto-retrying', async () => {
    let seenGeneration: number | null = null;
    await expect(
      fetchOpenings('all', {
        getSessionGeneration: () => 4,
        onUnauthorized: (gen) => {
          seenGeneration = gen;
        },
        fetchImpl: () =>
          Promise.resolve(
            new Response(JSON.stringify({ message: 'Session expired' }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof OpeningsApiError && err.status === 401 && err.code === 'UNAUTHORIZED',
    );
    expect(seenGeneration).toBe(4);

    // Rotated CSRF 403 refreshes token in background without auto-retrying POST
    let postCount = 0;
    let capturedCsrf: string | null = null;
    let refreshCount = 0;
    await expect(
      searchControlledCatalog(parseOperationKey('op_web_csrf_test'), undefined, {
        getCsrfToken: () => 'csrf_old_token_123',
        fetchImpl: (_url, init) => {
          postCount += 1;
          const headers = new Headers(init?.headers);
          capturedCsrf = headers.get('X-Tapjob-CSRF');
          return Promise.resolve(
            new Response(JSON.stringify({ message: 'Invalid or missing CSRF token.' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        },
        refreshSessionInBackground: () => {
          refreshCount += 1;
          return Promise.resolve({
            ok: true,
            authenticated: true,
            tokenChanged: true,
          });
        },
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof OpeningsApiError &&
        err.status === 403 &&
        err.code === 'CSRF_REFRESHED',
    );
    expect(capturedCsrf).toBe('csrf_old_token_123');
    expect(postCount).toBe(1);
    expect(refreshCount).toBe(1);

    // CSRF 403 where background refresh finds session expired converts to 401 and invalidates generation
    let expiredGen: number | null = null;
    await expect(
      searchControlledCatalog(parseOperationKey('op_web_csrf_expired'), undefined, {
        getSessionGeneration: () => 9,
        getCsrfToken: () => 'csrf_stale_999',
        onUnauthorized: (gen) => {
          expiredGen = gen;
        },
        fetchImpl: () =>
          Promise.resolve(
            new Response(JSON.stringify({ message: 'Invalid or missing CSRF token.' }), {
              status: 403,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        refreshSessionInBackground: () =>
          Promise.resolve({
            ok: true,
            authenticated: false,
            tokenChanged: false,
          }),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof OpeningsApiError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED',
    );
    expect(expiredGen).toBe(9);
  });
});
