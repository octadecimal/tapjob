import { parseFormAttemptId, parseOperationKey, parseRecordId } from '@tapjob/shared';
import { describe, expect, it, vi } from 'vitest';
import {
  completeSimulationApi,
  fetchRecordFormStatusApi,
  FormsApiError,
  getAttemptOriginalPdfUrl,
} from './api';

describe('forms web API client', () => {
  it('sends CSRF token on complete-simulation and refreshes rotated CSRF without auto-retrying', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'Invalid CSRF token.' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const refreshMock = vi.fn().mockResolvedValue({
      ok: true,
      authenticated: true,
      tokenChanged: true,
    });

    await expect(
      completeSimulationApi(
        parseFormAttemptId('fatt_test_1'),
        {
          expectedRecordRevision: 3,
          contentHash: 'a'.repeat(64),
          operationKey: parseOperationKey('op_complete_csrf'),
        },
        {
          fetchImpl: fetchMock,
          getCsrfToken: () => 'csrf_old',
          getSessionGeneration: () => 2,
          refreshSessionInBackground: refreshMock,
        },
      ),
    ).rejects.toMatchObject({
      status: 403,
      code: 'CSRF_REFRESHED',
    });

    // Must not silently auto-retry the mutation!
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(refreshMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(new Headers(init.headers).get('X-Tapjob-CSRF')).toBe('csrf_old');
  });

  it('invalidates stale session generation on 401 and builds safe relative PDF URLs', async () => {
    const onUnauthorized = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: 'Session expired' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );

    await expect(
      fetchRecordFormStatusApi(parseRecordId('rec_test_1'), undefined, {
        fetchImpl: fetchMock,
        getSessionGeneration: () => 7,
        onUnauthorized,
      }),
    ).rejects.toBeInstanceOf(FormsApiError);

    expect(onUnauthorized).toHaveBeenCalledWith(7);
    expect(getAttemptOriginalPdfUrl(parseFormAttemptId('fatt_abc_1'))).toBe(
      '/api/forms/attempts/fatt_abc_1/original-pdf',
    );
  });
});
