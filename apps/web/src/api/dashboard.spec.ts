import { parseOperationKey, parseRecordId } from '@tapjob/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  invalidateStaleSession,
  refreshAuthSession,
  resetAuthSessionForTest,
} from '../features/identity';
import {
  DashboardApiError,
  fetchApplicationDetail,
  fetchApplicationsList,
  fetchDashboardOverview,
  resolveNeedsYouItem,
} from './dashboard';

describe('dashboard web API client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    resetAuthSessionForTest();
  });

  it('calls relative /api/dashboard and validates response shape', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          participant: { id: 'part_fixture_renee', displayName: 'Renee', role: 'participant' },
          counts: {
            total: 0,
            checkFirst: 0,
            ready: 0,
            dismissed: 0,
            filling: 0,
            needsYou: 0,
            readyForReview: 0,
            simulated: 0,
          },
          summary: {
            openingsSaved: 0,
            inProgress: 0,
            simulated: 0,
            needsYou: 0,
            receiptsTracked: 0,
          },
          needsYou: [],
          recentActivity: [],
          lastCheckedAt: null,
          oldestCheckedAt: null,
          staleCount: 0,
          isStale: false,
          fetchedAt: '2026-12-22T20:00:00.000Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const overview = await fetchDashboardOverview();
    expect(fetchMock).toHaveBeenCalledWith('/api/dashboard', expect.objectContaining({ method: 'GET' }));
    expect(overview.participant.displayName).toBe('Renee');
  });

  it('passes group filter to /api/dashboard/applications', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          participant: { id: 'part_fixture_renee', displayName: 'Renee', role: 'participant' },
          counts: {
            total: 0,
            checkFirst: 0,
            ready: 0,
            dismissed: 0,
            filling: 0,
            needsYou: 0,
            readyForReview: 0,
            simulated: 0,
          },
          needsYouCount: 0,
          applications: [],
          lastCheckedAt: null,
          oldestCheckedAt: null,
          staleCount: 0,
          isStale: false,
          fetchedAt: '2026-12-22T20:00:00.000Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    await fetchApplicationsList('simulated');
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/dashboard/applications?group=simulated',
      expect.objectContaining({ method: 'GET' }),
    );
  });

  it('surfaces error message when API returns non-OK status', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Application not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(fetchApplicationDetail(parseRecordId('rec_missing'))).rejects.toThrow(
      'Application not found',
    );
  });

  it('posts resolution payload to /api/dashboard/needs-you/:id/resolve', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          record: {
            id: 'rec_1',
            participantId: 'part_fixture_renee',
            postingId: 'post_1',
            postingVersion: 'v1',
            title: 'Warehouse Associate',
            employer: 'Kettle River Beverage',
            status: 'filling',
            revision: 4,
            isSimulated: false,
            fitSummary: null,
            source: 'controlled-fixture',
            lastCheckedAt: '2026-12-22T20:00:00.000Z',
            createdAt: '2026-12-22T18:00:00.000Z',
            updatedAt: '2026-12-22T20:00:00.000Z',
          },
          event: {
            id: 'evt_4',
            recordId: 'rec_1',
            participantId: 'part_fixture_renee',
            revision: 4,
            eventType: 'attempt_resumed',
            fromStatus: 'needs_you',
            toStatus: 'filling',
            operationKey: 'op_1',
            dedupeKey: null,
            metadata: { resolution: 'answer_provided' },
            occurredAt: '2026-12-22T20:00:00.000Z',
          },
          replayed: false,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const result = await resolveNeedsYouItem(parseRecordId('rec_1'), {
      expectedRevision: 3,
      operationKey: parseOperationKey('op_1'),
      resolution: 'answer_provided',
      answerText: 'Yes',
      saveAnswer: false,
    });
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/dashboard/needs-you/rec_1/resolve',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(result.record.status).toBe('filling');
  });

  it('does not invalidate a newer session when an older 401 response arrives late', async () => {
    const oldGeneration = getSessionGeneration();
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          authenticated: true,
          providerMode: 'fake',
          participant: {
            participantId: 'part_1',
            role: 'participant',
            authSource: 'web_session',
            subjectId: 'sub_1',
            displayName: 'Renee',
          },
          email: 'renee@example.com',
          inviterDisplayName: 'Dana',
          csrfToken: 'csrf_token_new_1234567890',
          sessionExpiresAt: '2026-12-24T00:00:00.000Z',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await refreshAuthSession();

    expect(invalidateStaleSession(oldGeneration)).toBe(false);
    expect(getSessionCsrfToken()).toBe('csrf_token_new_1234567890');
  });

  it('distinguishes recoverable rotated-CSRF 403 from persistent 403 without auto-retrying mutation', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            providerMode: 'fake',
            participant: {
              participantId: 'part_1',
              role: 'participant',
              authSource: 'web_session',
              subjectId: 'sub_1',
              displayName: 'Renee',
            },
            email: 'renee@example.com',
            inviterDisplayName: 'Dana',
            csrfToken: 'csrf_old_token_1234567890',
            sessionExpiresAt: '2026-12-24T00:00:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Invalid or missing CSRF token.' }), {
          status: 403,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            authenticated: true,
            providerMode: 'fake',
            participant: {
              participantId: 'part_1',
              role: 'participant',
              authSource: 'web_session',
              subjectId: 'sub_1',
              displayName: 'Renee',
            },
            email: 'renee@example.com',
            inviterDisplayName: 'Dana',
            csrfToken: 'csrf_rotated_token_9876543210',
            sessionExpiresAt: '2026-12-24T00:00:00.000Z',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );

    await refreshAuthSession();

    let caught: unknown;
    try {
      await resolveNeedsYouItem(parseRecordId('rec_1'), {
        expectedRevision: 3,
        operationKey: parseOperationKey('op_csrf_1'),
        resolution: 'return_to_openings',
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(DashboardApiError);
    expect((caught as DashboardApiError).code).toBe('CSRF_REFRESHED');
    expect(getSessionCsrfToken()).toBe('csrf_rotated_token_9876543210');
  });
});
