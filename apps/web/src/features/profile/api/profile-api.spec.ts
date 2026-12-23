import { parseOperationKey } from '@tapjob/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  refreshAuthSession,
  resetAuthSessionForTest,
} from '../../identity';
import {
  configureProfileBackgroundRefresh,
  configureProfileRequestAuth,
  configureProfileUnauthorizedHandler,
  deleteResumePdf,
  fetchProfile,
  ProfileApiError,
  resolveResumeUploadContentType,
  saveProfileStep,
  uploadResumePdf,
} from './profile-api';

const SAMPLE_RESPONSE = {
  profile: {
    participantId: 'part_synthetic_renee',
    firstName: 'Renee',
    experienceSummary: '',
    desiredRoles: '',
    location: 'Spokane, WA',
    workplaceModes: ['in_person'],
    relocation: 'no',
    mustHaves: ['At least $19 an hour'],
    resume: null,
    currentStep: 'resume',
    completedSteps: ['name'],
    setupCompletedAt: null,
    revision: 1,
    createdAt: '2026-12-22T20:00:00.000Z',
    updatedAt: '2026-12-22T20:00:00.000Z',
  },
  account: {
    participantId: 'part_synthetic_renee',
    email: 'renee.calloway@example.com',
    displayName: 'Renee Calloway',
  },
};

describe('profile same-origin API client', () => {
  afterEach(() => {
    configureProfileRequestAuth(null);
    configureProfileUnauthorizedHandler(null);
    configureProfileBackgroundRefresh(null);
    resetAuthSessionForTest();
    vi.restoreAllMocks();
  });

  it('fetches and validates profile via relative /api/profile with no-store and same-origin credentials', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_RESPONSE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await fetchProfile(fetchMock);
    expect(fetchMock).toHaveBeenCalledWith('/api/profile', {
      credentials: 'same-origin',
      method: 'GET',
      cache: 'no-store',
      headers: {
        'x-tapjob-requested-with': 'fetch',
        Accept: 'application/json',
      },
    });
    expect(res.profile.firstName).toBe('Renee');
  });

  it('binds default mutating headers to merged identity CSRF token and clears cache on 401', async () => {
    // Seed identity auth-store with an active session carrying a CSRF token
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          authenticated: true,
          providerMode: 'fake',
          participant: {
            participantId: 'part_synthetic_renee',
            role: 'participant',
            authSource: 'web_session',
            subjectId: 'sub_renee',
            displayName: 'Renee Calloway',
          },
          email: 'renee.calloway@example.com',
          inviterDisplayName: 'Dana Whitfield',
          csrfToken: 'csrf_live_token_99',
          sessionExpiresAt: '2026-12-30T00:00:00.000Z',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    await refreshAuthSession();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...SAMPLE_RESPONSE, replayed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            statusCode: 401,
            message: 'Your session is no longer valid. Please sign in again.',
            error: 'Unauthorized',
          }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await saveProfileStep(
      {
        step: 'name',
        firstName: 'Renee',
        operationKey: parseOperationKey('op_csrf_live'),
        expectedRevision: 0,
        mode: 'setup',
      },
      fetchMock,
    );

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/profile/steps/name',
      expect.objectContaining({
        credentials: 'same-origin',
        method: 'PUT',
        headers: expect.objectContaining({
          'x-tapjob-csrf': 'csrf_live_token_99',
          'x-tapjob-requested-with': 'fetch',
        }) as Record<string, string>,
      }),
    );

    // 401 triggers unauthorized handler (for cache clear + auth refresh) and is non-retryable
    const onUnauthorized = vi.fn();
    configureProfileUnauthorizedHandler(onUnauthorized);
    await expect(fetchProfile(fetchMock)).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      retryable: false,
      message: 'Your session is no longer valid. Please sign in again.',
    });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it('surfaces NestJS and structured 403 errors accurately as non-retryable', async () => {
    configureProfileRequestAuth((method) =>
      method === 'GET' ? {} : { 'x-tapjob-csrf': 'tok_session_42' },
    );

    const nest403Fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          statusCode: 403,
          message: 'Invalid or missing CSRF token.',
          error: 'Forbidden',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(
      saveProfileStep(
        {
          step: 'name',
          firstName: 'Renee',
          operationKey: parseOperationKey('op_csrf_403'),
          expectedRevision: 0,
          mode: 'setup',
        },
        nest403Fetch,
      ),
    ).rejects.toMatchObject({
      name: 'ProfileApiError',
      code: 'FORBIDDEN',
      status: 403,
      retryable: false,
      message: 'Invalid or missing CSRF token.',
    });

    const plain403Fetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('Forbidden', { status: 403, headers: { 'Content-Type': 'text/plain' } }),
    );
    await expect(fetchProfile(plain403Fetch)).rejects.toMatchObject({
      code: 'FORBIDDEN',
      status: 403,
      retryable: false,
    });
  });

  it('saves a profile step and surfaces structured API errors', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'VALIDATION_ERROR',
            message: 'Enter your first name.',
            fieldErrors: { firstName: 'Enter your first name.' },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...SAMPLE_RESPONSE, replayed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    await expect(
      saveProfileStep(
        {
          step: 'name',
          firstName: '',
          operationKey: parseOperationKey('op_fail_1'),
          expectedRevision: 0,
          mode: 'setup',
        },
        fetchMock,
      ),
    ).rejects.toMatchObject({
      name: 'ProfileApiError',
      code: 'VALIDATION_ERROR',
      status: 400,
      retryable: false,
      fieldErrors: { firstName: 'Enter your first name.' },
    });

    const ok = await saveProfileStep(
      {
        step: 'name',
        firstName: 'Renee',
        operationKey: parseOperationKey('op_ok_1'),
        expectedRevision: 0,
        mode: 'setup',
      },
      fetchMock,
    );
    expect(ok.replayed).toBe(false);
    expect(ok.profile.firstName).toBe('Renee');
  });

  it('handles empty browser MIME type for .pdf uploads, uploads raw bytes, and deletes stored resume', async () => {
    expect(resolveResumeUploadContentType({ name: 'resume.pdf', type: '' })).toBe(
      'application/pdf',
    );
    expect(resolveResumeUploadContentType({ name: 'notes.txt', type: '' })).toBe(
      'application/octet-stream',
    );
    expect(resolveResumeUploadContentType({ name: 'resume.pdf', type: 'text/plain' })).toBe(
      'text/plain',
    );

    const pdfBlob = new Blob(['%PDF-1.7\n%%EOF\n']);
    const emptyMimePdfFile = new File([pdfBlob], 'Renee-Resume.pdf', { type: '' });

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            code: 'PDF_TOO_LARGE',
            message: 'This PDF is too large.',
          }),
          { status: 413, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...SAMPLE_RESPONSE, replayed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    await expect(
      uploadResumePdf(
        {
          file: emptyMimePdfFile,
          operationKey: parseOperationKey('op_pdf_big'),
          expectedRevision: 1,
          mode: 'setup',
        },
        fetchMock,
      ),
    ).rejects.toBeInstanceOf(ProfileApiError);

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      '/api/profile/resume',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          'Content-Type': 'application/pdf',
        }) as Record<string, string>,
      }),
    );

    const del = await deleteResumePdf(
      {
        operationKey: parseOperationKey('op_pdf_del'),
        expectedRevision: 2,
      },
      fetchMock,
    );
    expect(del.profile.resume).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/profile/resume', {
      credentials: 'same-origin',
      method: 'DELETE',
      headers: {
        'x-tapjob-requested-with': 'fetch',
        Accept: 'application/json',
        'X-Tapjob-Operation-Key': 'op_pdf_del',
        'X-Tapjob-Expected-Revision': '2',
      },
    });
  });

  it('refreshes rotated CSRF token in background on 403 without auto-retrying and uses the fresh token on explicit retry', async () => {
    const globalFetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            providerMode: 'fake',
            participant: {
              participantId: 'part_synthetic_renee',
              role: 'participant',
              authSource: 'web_session',
              subjectId: 'sub_renee',
              displayName: 'Renee Calloway',
            },
            email: 'renee.calloway@example.com',
            inviterDisplayName: 'Dana Whitfield',
            csrfToken: 'csrf_old_token_1',
            sessionExpiresAt: '2026-12-30T00:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            providerMode: 'fake',
            participant: {
              participantId: 'part_synthetic_renee',
              role: 'participant',
              authSource: 'web_session',
              subjectId: 'sub_renee',
              displayName: 'Renee Calloway',
            },
            email: 'renee.calloway@example.com',
            inviterDisplayName: 'Dana Whitfield',
            csrfToken: 'csrf_rotated_token_2',
            sessionExpiresAt: '2026-12-30T00:00:00.000Z',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    await refreshAuthSession();
    expect(getSessionCsrfToken()).toBe('csrf_old_token_1');

    const stepFetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            statusCode: 403,
            message: 'Invalid or missing CSRF token.',
            error: 'Forbidden',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...SAMPLE_RESPONSE, replayed: false }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const payload = {
      step: 'name' as const,
      firstName: 'Renee',
      operationKey: parseOperationKey('op_csrf_rotate_1'),
      expectedRevision: 0,
      mode: 'setup' as const,
    };

    await expect(saveProfileStep(payload, stepFetchMock)).rejects.toMatchObject({
      code: 'CSRF_REFRESHED',
      status: 403,
      retryable: true,
      message: 'Your security token was refreshed. Review your changes and try again.',
    });

    // Must NOT auto-retry the write; background refresh updated token in store.
    expect(stepFetchMock).toHaveBeenCalledTimes(1);
    expect(globalFetchSpy).toHaveBeenCalledTimes(2);
    expect(getSessionCsrfToken()).toBe('csrf_rotated_token_2');

    // Explicit user retry sends the rotated CSRF token.
    await saveProfileStep(payload, stepFetchMock);
    expect(stepFetchMock).toHaveBeenCalledTimes(2);
    expect(stepFetchMock).toHaveBeenNthCalledWith(
      2,
      '/api/profile/steps/name',
      expect.objectContaining({
        headers: expect.objectContaining({
          'x-tapjob-csrf': 'csrf_rotated_token_2',
        }) as Record<string, string>,
      }),
    );
  });

  it('passes startGeneration to unauthorized handler on 401 and when background refresh reveals expired session', async () => {
    const startGen = getSessionGeneration();
    const onUnauthorized = vi.fn();
    configureProfileUnauthorizedHandler(onUnauthorized);
    configureProfileBackgroundRefresh(() =>
      Promise.resolve({
        ok: true,
        authenticated: false,
        tokenChanged: false,
      }),
    );

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          statusCode: 403,
          message: 'Invalid or missing CSRF token.',
        }),
        { status: 403, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await expect(
      saveProfileStep(
        {
          step: 'name',
          firstName: 'Renee',
          operationKey: parseOperationKey('op_expired_during_csrf'),
          expectedRevision: 0,
          mode: 'setup',
        },
        fetchMock,
      ),
    ).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
      status: 401,
      retryable: false,
    });

    expect(onUnauthorized).toHaveBeenCalledWith(startGen);
  });
});
