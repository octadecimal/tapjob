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

  it('notifies onUnauthorized on 401 and maps 401/403 to plain-language messages without exposing raw server details', async () => {
    let unauthorizedCalled = false;
    await expect(
      fetchSavedAnswers({
        onUnauthorized: () => {
          unauthorizedCalled = true;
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
    expect(unauthorizedCalled).toBe(true);

    await expect(
      submitAnswer(
        {
          question: 'When can you start?',
          value: 'January 4',
          save: true,
          operationKey: createAnswerOperationKey('submit'),
        },
        {
          fetchImpl: () =>
            Promise.resolve(
              new Response(JSON.stringify({ message: 'Invalid or missing CSRF token.' }), {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
              }),
            ),
        },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof AnswersApiError &&
        err.status === 403 &&
        err.code === 'FORBIDDEN' &&
        err.message === toPlainAnswerErrorMessage('FORBIDDEN', 403),
    );
  });
});
