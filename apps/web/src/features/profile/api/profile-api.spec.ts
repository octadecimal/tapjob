import { parseOperationKey } from '@tapjob/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deleteResumePdf,
  fetchProfile,
  ProfileApiError,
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
    vi.restoreAllMocks();
  });

  it('fetches and validates profile via relative /api/profile', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify(SAMPLE_RESPONSE), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await fetchProfile(fetchMock);
    expect(fetchMock).toHaveBeenCalledWith('/api/profile', {
      method: 'GET',
      headers: { Accept: 'application/json' },
    });
    expect(res.profile.firstName).toBe('Renee');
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

  it('uploads raw PDF bytes with required headers and deletes stored resume', async () => {
    const pdfBlob = new Blob(['%PDF-1.7\n%%EOF\n'], { type: 'application/pdf' });
    const file = new File([pdfBlob], 'Renee-Resume.pdf', { type: 'application/pdf' });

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
          file,
          operationKey: parseOperationKey('op_pdf_big'),
          expectedRevision: 1,
          mode: 'setup',
        },
        fetchMock,
      ),
    ).rejects.toBeInstanceOf(ProfileApiError);

    const del = await deleteResumePdf(
      {
        operationKey: parseOperationKey('op_pdf_del'),
        expectedRevision: 2,
      },
      fetchMock,
    );
    expect(del.profile.resume).toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith('/api/profile/resume', {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        'X-Tapjob-Operation-Key': 'op_pdf_del',
        'X-Tapjob-Expected-Revision': '2',
      },
    });
  });
});
