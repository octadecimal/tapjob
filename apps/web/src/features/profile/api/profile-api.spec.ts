import { parseOperationKey } from '@tapjob/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  configureProfileRequestAuth,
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
      headers: { Accept: 'application/json' },
    });
    expect(res.profile.firstName).toBe('Renee');
  });

  it('supports injectable session/CSRF headers and surfaces 403 accurately as non-retryable', async () => {
    configureProfileRequestAuth((method) =>
      method === 'GET' ? {} : { 'X-CSRF-Token': 'tok_session_42' },
    );

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 'FORBIDDEN',
          message: 'CSRF token missing or invalid.',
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
        fetchMock,
      ),
    ).rejects.toMatchObject({
      name: 'ProfileApiError',
      code: 'FORBIDDEN',
      status: 403,
      retryable: false,
      message: 'CSRF token missing or invalid.',
    });

    expect(fetchMock).toHaveBeenCalledWith(
      '/api/profile/steps/name',
      expect.objectContaining({
        credentials: 'same-origin',
        method: 'PUT',
        headers: expect.objectContaining({
          'X-CSRF-Token': 'tok_session_42',
        }) as Record<string, string>,
      }),
    );

    // Non-JSON 403 fallback also produces non-retryable FORBIDDEN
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
        Accept: 'application/json',
        'X-Tapjob-Operation-Key': 'op_pdf_del',
        'X-Tapjob-Expected-Revision': '2',
      },
    });
  });
});
