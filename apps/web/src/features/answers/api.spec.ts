import { describe, expect, it } from 'vitest';
import {
  AnswersApiError,
  createAnswerOperationKey,
  deleteSavedAnswer,
  editSavedAnswer,
  fetchAnswerOperationStatus,
  fetchSavedAnswers,
  submitAnswer,
  toPlainAnswerErrorMessage,
} from './api';

describe('Saved Answers web API client', () => {
  it('fetches relative /api/answers with credentials: same-origin and cache: no-store', async () => {
    let requestedUrl = '';
    let capturedInit: RequestInit | undefined;
    const result = await fetchSavedAnswers({
      fetchImpl: (url, init) => {
        requestedUrl = url;
        capturedInit = init;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              answers: [
                {
                  meaningKey: 'saturday_availability',
                  canonicalQuestion: 'Are you available to work Saturdays?',
                  shortLabel: 'Saturdays',
                  value: 'Yes',
                  revision: 1,
                  usedCount: 2,
                  lastConfirmedAt: '2026-12-18T16:00:00.000Z',
                  createdAt: '2026-12-14T16:00:00.000Z',
                  updatedAt: '2026-12-18T16:00:00.000Z',
                },
              ],
              savingNotice: 'Saved automatically unless you opt out.',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      },
    });

    expect(requestedUrl).toBe('/api/answers');
    expect(capturedInit?.credentials).toBe('same-origin');
    expect(capturedInit?.cache).toBe('no-store');
    expect(result.answers).toHaveLength(1);
    expect(result.answers[0]?.value).toBe('Yes');
  });

  it('attaches X-Tapjob-CSRF on PATCH, DELETE, and POST mutations and reads operation status', async () => {
    const calls: { url: string; method: string; csrf: string | undefined; body: unknown }[] = [];
    const fetchImpl = (url: string, init?: RequestInit) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({
        url,
        method: init?.method ?? 'GET',
        csrf: headers['X-Tapjob-CSRF'],
        body,
      });

      if (url.startsWith('/api/answers/operations/')) {
        return Promise.resolve(
          new Response(JSON.stringify({ status: 'not_found' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }

      if (url === '/api/answers/saturday_availability' && init?.method === 'PATCH') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              answer: {
                meaningKey: 'saturday_availability',
                canonicalQuestion: 'Are you available to work Saturdays?',
                shortLabel: 'Saturdays',
                value: 'Mornings only',
                revision: 2,
                usedCount: 2,
                lastConfirmedAt: '2026-12-22T22:00:00.000Z',
                createdAt: '2026-12-14T16:00:00.000Z',
                updatedAt: '2026-12-22T22:00:00.000Z',
              },
              replayed: false,
              invalidatedRecordIds: ['rec_1'],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }

      if (url === '/api/answers/saturday_availability' && init?.method === 'DELETE') {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              meaningKey: 'saturday_availability',
              deletedAt: '2026-12-22T22:05:00.000Z',
              revision: 3,
              replayed: false,
              invalidatedRecordIds: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }

      return Promise.resolve(
        new Response(
          JSON.stringify({
            outcome: 'accepted_once',
            persisted: false,
            meaningKey: null,
            canonicalQuestion: null,
            shortLabel: null,
            question: 'Are you comfortable operating a pallet jack?',
            value: 'Yes, I can',
            replayed: false,
            invalidatedRecordIds: [],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    const opts = { fetchImpl, getCsrfToken: () => 'csrf_tok_123' };

    const editKey = createAnswerOperationKey('edit');
    const edited = await editSavedAnswer(
      'saturday_availability',
      { value: 'Mornings only', expectedRevision: 1, operationKey: editKey },
      opts,
    );
    expect(edited.answer.revision).toBe(2);

    const delKey = createAnswerOperationKey('delete');
    const deleted = await deleteSavedAnswer(
      'saturday_availability',
      { expectedRevision: 2, confirmed: true, operationKey: delKey },
      opts,
    );
    expect(deleted.revision).toBe(3);

    const optOutKey = createAnswerOperationKey('submit');
    const once = await submitAnswer(
      {
        question: 'Are you comfortable operating a pallet jack?',
        value: 'Yes, I can',
        save: false,
        operationKey: optOutKey,
      },
      opts,
    );
    expect(once.outcome).toBe('accepted_once');

    const opStatus = await fetchAnswerOperationStatus(editKey, opts);
    expect(opStatus).toEqual({ status: 'not_found' });

    expect(calls.map((c) => [c.method, c.csrf])).toEqual([
      ['PATCH', 'csrf_tok_123'],
      ['DELETE', 'csrf_tok_123'],
      ['POST', 'csrf_tok_123'],
      ['GET', undefined],
    ]);
  });

  it('notifies onUnauthorized with captured session generation on 401 and refreshes rotated CSRF in background without auto-retrying mutations', async () => {
    let seenGeneration: number | null = null;
    await expect(
      fetchSavedAnswers({
        getSessionGeneration: () => 7,
        onUnauthorized: (expectedGeneration) => {
          seenGeneration = expectedGeneration;
        },
        fetchImpl: () =>
          Promise.resolve(
            new Response(
              JSON.stringify({ error: 'UNAUTHORIZED', message: 'Internal raw detail xyz' }),
              {
                status: 401,
                headers: { 'Content-Type': 'application/json' },
              },
            ),
          ),
      }),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED' &&
        !err.message.includes('Internal raw detail') &&
        err.message === toPlainAnswerErrorMessage('UNAUTHORIZED', 401),
    );
    expect(seenGeneration).toBe(7);

    // Rotated CSRF 403 triggers background refresh without auto-retrying the mutation
    let mutationFetchCount = 0;
    let backgroundRefreshCalls = 0;
    await expect(
      submitAnswer(
        {
          question: 'When can you start?',
          value: 'January 4',
          save: true,
          operationKey: createAnswerOperationKey('submit'),
        },
        {
          fetchImpl: () => {
            mutationFetchCount += 1;
            return Promise.resolve(
              new Response(JSON.stringify({ message: 'Invalid or missing CSRF token.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
              }),
            );
          },
          refreshSessionInBackground: () => {
            backgroundRefreshCalls += 1;
            return Promise.resolve({
              ok: true,
              authenticated: true,
              tokenChanged: true,
            });
          },
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.status === 403 &&
        err.code === 'CSRF_REFRESHED' &&
        err.message === toPlainAnswerErrorMessage('CSRF_REFRESHED', 403),
    );
    expect(mutationFetchCount).toBe(1);
    expect(backgroundRefreshCalls).toBe(1);

    // CSRF 403 where background refresh finds session expired converts to 401 and notifies generation
    let expiredGen: number | null = null;
    await expect(
      editSavedAnswer(
        'start_date',
        {
          value: 'January 10',
          expectedRevision: 1,
          operationKey: createAnswerOperationKey('edit'),
        },
        {
          getSessionGeneration: () => 11,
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
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.status === 401 &&
        err.code === 'UNAUTHORIZED',
    );
    expect(expiredGen).toBe(11);
  });

  it('maps unreadable, truncated, or malformed 2xx mutation responses to uncertain NETWORK_ERROR so readback runs before retry or opt-out', async () => {
    // 1. Truncated/unreadable JSON body on 200 submitAnswer -> uncertain NETWORK_ERROR
    await expect(
      submitAnswer(
        {
          question: 'Are you available to work Saturdays?',
          value: 'Yes',
          save: true,
          operationKey: createAnswerOperationKey('submit'),
        },
        {
          fetchImpl: () =>
            Promise.resolve(
              new Response('{"outcome":"saved","persis', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.code === 'NETWORK_ERROR' &&
        err.isUncertainWrite(),
    );

    // 2. Schema-malformed 200 JSON on editSavedAnswer -> uncertain NETWORK_ERROR
    await expect(
      editSavedAnswer(
        'saturday_availability',
        {
          value: 'Mornings only',
          expectedRevision: 1,
          operationKey: createAnswerOperationKey('edit'),
        },
        {
          fetchImpl: () =>
            Promise.resolve(
              new Response(JSON.stringify({ unexpected: true }), {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.code === 'NETWORK_ERROR' &&
        err.isUncertainWrite(),
    );

    // 3. Truncated 200 body on deleteSavedAnswer -> uncertain NETWORK_ERROR
    await expect(
      deleteSavedAnswer(
        'saturday_availability',
        {
          expectedRevision: 1,
          confirmed: true,
          operationKey: createAnswerOperationKey('delete'),
        },
        {
          fetchImpl: () =>
            Promise.resolve(
              new Response('', {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.code === 'NETWORK_ERROR' &&
        err.isUncertainWrite(),
    );
  });
});
