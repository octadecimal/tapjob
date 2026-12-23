import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  fetchAuthSession,
  formatAuthErrorMessage,
  previewInvitationToken,
  resetAuthSessionForTest,
  signOutSession,
  startGoogleSignInRequest,
} from './index';

function readFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

describe('web identity API client and auth adapter', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAuthSessionForTest();
  });

  it('fetches and validates same-origin auth session via relative /api path', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const fetchMock: typeof fetch = (input, init) => {
      calls.push({ url: readFetchUrl(input), init });
      return Promise.resolve(
        new Response(
          JSON.stringify({
            authenticated: true,
            providerMode: 'fake',
            participant: {
              participantId: 'part_abc123',
              role: 'participant',
              authSource: 'web_session',
              subjectId: 'google:sub-1',
              displayName: 'Renee Calloway',
            },
            email: 'renee.calloway@example.com',
            inviterDisplayName: 'Dana Whitfield',
            csrfToken: 'csrf_token_value_1234567890',
            sessionExpiresAt: '2026-12-30T00:00:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    };
    vi.stubGlobal('fetch', fetchMock);

    const session = await fetchAuthSession();
    expect(session.authenticated).toBe(true);
    expect(calls[0]?.url).toBe('/api/auth/session');
    expect(calls[0]?.init?.credentials).toBe('same-origin');
  });

  it('sends X-Tapjob-Requested-With on sign-in start and X-Tapjob-CSRF on sign-out', async () => {
    const calls: { url: string; init: RequestInit | undefined }[] = [];
    const responses = [
      new Response(
        JSON.stringify({
          status: 'valid',
          inviterDisplayName: 'Dana Whitfield',
          expiresAt: '2026-12-30T00:00:00.000Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      new Response(
        JSON.stringify({ authorizationUrl: '/api/auth/fake-google/authorize?state=abc' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    ];
    let idx = 0;
    const fetchMock: typeof fetch = (input, init) => {
      calls.push({ url: readFetchUrl(input), init });
      const res = responses[idx];
      idx += 1;
      if (res === undefined) {
        throw new Error('Unexpected fetch call');
      }
      return Promise.resolve(res);
    };
    vi.stubGlobal('fetch', fetchMock);

    const preview = await previewInvitationToken('raw-secret-token');
    expect(preview.status).toBe('valid');
    expect(preview.inviterDisplayName).toBe('Dana Whitfield');

    const started = await startGoogleSignInRequest({
      inviteToken: 'raw-secret-token',
      returnTo: '/openings',
    });
    expect(started.authorizationUrl).toContain('/api/auth/fake-google/authorize');
    expect(calls[1]?.url).toBe('/api/auth/google/start');
    expect(calls[1]?.init?.method).toBe('POST');
    expect((calls[1]?.init?.headers as Record<string, string>)['x-tapjob-requested-with']).toBe(
      'fetch',
    );

    await signOutSession('csrf_token_value_1234567890');
    expect(calls[2]?.url).toBe('/api/auth/sign-out');
    expect(calls[2]?.init?.method).toBe('POST');
    expect((calls[2]?.init?.headers as Record<string, string>)['x-tapjob-csrf']).toBe(
      'csrf_token_value_1234567890',
    );
  });

  it('maps auth error codes to user-friendly messages without exposing raw tokens', () => {
    expect(formatAuthErrorMessage('cancelled')).toMatch(/cancelled/i);
    expect(formatAuthErrorMessage('no_account')).toMatch(/invitation link/i);
    expect(formatAuthErrorMessage('invite_used')).toMatch(/already been used/i);
    expect(formatAuthErrorMessage('unknown_value')).toBeNull();
  });
});
