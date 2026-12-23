import {
  ANSWER_ERROR_CODES,
  parseAnswerOperationStatusResponse,
  parseDeleteSavedAnswerResponse,
  parseEditSavedAnswerResponse,
  parseListSavedAnswersResponse,
  parseOperationKey,
  parseResolveAnswerResponse,
  parseSubmitAnswerResponse,
  type AnswerErrorCode,
  type AnswerMeaningKey,
  type AnswerOperationStatusResponse,
  type DeleteSavedAnswerInput,
  type DeleteSavedAnswerResponse,
  type EditSavedAnswerInput,
  type EditSavedAnswerResponse,
  type ListSavedAnswersResponse,
  type OperationKey,
  type ResolveAnswerInput,
  type ResolveAnswerResponse,
  type SubmitAnswerInput,
  type SubmitAnswerResponse,
} from '@tapjob/shared';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  invalidateStaleSession,
  refreshSessionInBackground,
  type BackgroundSessionRefreshResult,
} from '../identity';

export type AnswersFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface AnswersApiOptions {
  readonly fetchImpl?: AnswersFetchLike;
  readonly getHeaders?: () => Record<string, string>;
  readonly getCsrfToken?: () => string | null;
  readonly getSessionGeneration?: () => number;
  readonly onUnauthorized?: (expectedGeneration: number) => void;
  readonly refreshSessionInBackground?: () => Promise<BackgroundSessionRefreshResult>;
}

export type AnswersClientErrorCode =
  | AnswerErrorCode
  | 'CSRF_REFRESHED'
  | 'FORBIDDEN'
  | 'NETWORK_ERROR'
  | 'UNKNOWN';

export class AnswersApiError extends Error {
  public readonly status: number;
  public readonly code: AnswersClientErrorCode;

  public constructor(status: number, code: AnswersClientErrorCode, message: string) {
    super(message);
    this.name = 'AnswersApiError';
    this.status = status;
    this.code = code;
  }

  public isUncertainWrite(): boolean {
    return this.code === 'NETWORK_ERROR' || this.status >= 500 || this.status === 0;
  }
}

export function toPlainAnswerErrorMessage(code: AnswersClientErrorCode, status: number): string {
  switch (code) {
    case 'UNAUTHORIZED':
      return 'Sign in to manage your saved answers.';
    case 'CSRF_REFRESHED':
      return 'Your security token was refreshed. Your draft is still here — review and try again.';
    case 'FORBIDDEN':
      return 'Your session could not verify that change. Reload the page and try again.';
    case 'NOT_FOUND':
      return 'This saved answer is no longer available. Reload to see your current list.';
    case 'STALE_REVISION':
    case 'STALE_REPLAY':
      return 'This answer changed somewhere else. Reload the latest version before saving.';
    case 'IDEMPOTENCY_CONFLICT':
      return 'That request conflicted with an earlier save. Check your latest answer and try again.';
    case 'SENSITIVE_REJECTED':
      return "Tapjob doesn't save or fill sensitive questions or private IDs during this trial.";
    case 'QUESTION_REQUIRES_CLARIFICATION':
      return 'This question needs a direct answer for this form and cannot be saved automatically.';
    case 'CONFIRMATION_REQUIRED':
      return 'Confirm deletion before removing this saved answer.';
    case 'VALIDATION_ERROR':
      return 'Enter an answer of 500 characters or fewer.';
    case 'NETWORK_ERROR':
      return 'Could not confirm whether Tapjob saved your change. Check status before trying again.';
    case 'UNKNOWN':
      if (status === 401) {
        return 'Sign in to manage your saved answers.';
      }
      if (status === 403) {
        return 'Your session could not verify that change. Reload the page and try again.';
      }
      if (status >= 500) {
        return 'Something went wrong while saving. Check whether it saved before trying again.';
      }
      return 'Could not complete that request. Try again.';
  }
}

function isKnownErrorCode(value: unknown): value is AnswerErrorCode {
  return (
    typeof value === 'string' &&
    (ANSWER_ERROR_CODES as readonly string[]).includes(value)
  );
}

function defaultFetch(input: string, init?: RequestInit): Promise<Response> {
  return fetch(input, init);
}

function buildHeaders(
  options?: AnswersApiOptions,
  hasJsonBody = false,
  requiresCsrf = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...options?.getHeaders?.(),
  };
  if (hasJsonBody) {
    headers['Content-Type'] = 'application/json';
  }
  if (requiresCsrf) {
    const csrfToken =
      options?.getCsrfToken !== undefined ? options.getCsrfToken() : getSessionCsrfToken();
    if (csrfToken !== null && csrfToken.trim().length > 0) {
      headers['X-Tapjob-CSRF'] = csrfToken;
    }
  }
  return headers;
}

async function parseErrorResponse(
  response: Response,
): Promise<{ readonly error: AnswersApiError; readonly rawMessage: string | null }> {
  let code: AnswersClientErrorCode =
    response.status === 401 ? 'UNAUTHORIZED' : response.status === 403 ? 'FORBIDDEN' : 'UNKNOWN';
  let rawMessage: string | null = null;

  try {
    const raw: unknown = await response.json();
    if (raw !== null && typeof raw === 'object') {
      const record = raw as Record<string, unknown>;
      if (isKnownErrorCode(record.error)) {
        code = record.error;
      }
      if (typeof record.message === 'string' && record.message.trim().length > 0) {
        rawMessage = record.message;
      }
    }
  } catch {
    // Keep fallback error code when response body is not JSON.
  }

  return {
    error: new AnswersApiError(
      response.status,
      code,
      toPlainAnswerErrorMessage(code, response.status),
    ),
    rawMessage,
  };
}

function isCsrfFailure(status: number, rawMessage: string | null): boolean {
  return status === 403 && rawMessage !== null && /csrf/i.test(rawMessage);
}

async function requestJson(
  url: string,
  init: RequestInit,
  options?: AnswersApiOptions,
  requiresCsrf = false,
): Promise<unknown> {
  const fetchImpl = options?.fetchImpl ?? defaultFetch;
  const startGeneration =
    options?.getSessionGeneration !== undefined
      ? options.getSessionGeneration()
      : getSessionGeneration();

  const notifyUnauthorized = () => {
    if (options?.onUnauthorized !== undefined) {
      options.onUnauthorized(startGeneration);
    } else if (options?.fetchImpl === undefined) {
      invalidateStaleSession(startGeneration);
    }
  };

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new AnswersApiError(
      0,
      'NETWORK_ERROR',
      toPlainAnswerErrorMessage('NETWORK_ERROR', 0),
    );
  }

  if (!response.ok) {
    if (response.status === 401) {
      notifyUnauthorized();
      const parsed = await parseErrorResponse(response);
      throw parsed.error;
    }

    const parsed = await parseErrorResponse(response);
    if (requiresCsrf && isCsrfFailure(response.status, parsed.rawMessage)) {
      const refreshFn =
        options?.refreshSessionInBackground ??
        (options?.fetchImpl === undefined ? refreshSessionInBackground : undefined);
      if (refreshFn !== undefined) {
        const refreshed = await refreshFn();
        if (refreshed.ok && refreshed.authenticated && refreshed.tokenChanged) {
          // Never auto-retry mutations; preserve the mounted draft and let the user retry.
          throw new AnswersApiError(
            403,
            'CSRF_REFRESHED',
            toPlainAnswerErrorMessage('CSRF_REFRESHED', 403),
          );
        }
        if (refreshed.ok && !refreshed.authenticated) {
          notifyUnauthorized();
          throw new AnswersApiError(
            401,
            'UNAUTHORIZED',
            toPlainAnswerErrorMessage('UNAUTHORIZED', 401),
          );
        }
      }
    }

    throw parsed.error;
  }

  return response.json();
}

async function requestParsedMutation<T>(
  url: string,
  init: RequestInit,
  parse: (payload: unknown) => T,
  options?: AnswersApiOptions,
): Promise<T> {
  let payload: unknown;
  try {
    payload = await requestJson(url, init, options, true);
  } catch (error) {
    if (error instanceof AnswersApiError) {
      throw error;
    }
    // Unreadable or truncated 2xx mutation response: treat as uncertain write so
    // operation status readback runs before any retry or opt-out switch.
    throw new AnswersApiError(
      0,
      'NETWORK_ERROR',
      toPlainAnswerErrorMessage('NETWORK_ERROR', 0),
    );
  }

  try {
    return parse(payload);
  } catch {
    throw new AnswersApiError(
      0,
      'NETWORK_ERROR',
      toPlainAnswerErrorMessage('NETWORK_ERROR', 0),
    );
  }
}

export function createAnswerOperationKey(prefix: 'submit' | 'edit' | 'delete'): OperationKey {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${String(Date.now())}_${Math.random().toString(36).slice(2, 12)}`;
  return parseOperationKey(`op_ans_${prefix}_${randomPart}`);
}

export async function fetchSavedAnswers(
  options?: AnswersApiOptions,
): Promise<ListSavedAnswersResponse> {
  const payload = await requestJson(
    '/api/answers',
    {
      method: 'GET',
      headers: buildHeaders(options, false, false),
    },
    options,
  );
  return parseListSavedAnswersResponse(payload);
}

export async function fetchAnswerOperationStatus(
  operationKey: OperationKey,
  options?: AnswersApiOptions,
): Promise<AnswerOperationStatusResponse> {
  const payload = await requestJson(
    `/api/answers/operations/${encodeURIComponent(operationKey)}`,
    {
      method: 'GET',
      headers: buildHeaders(options, false, false),
    },
    options,
  );
  return parseAnswerOperationStatusResponse(payload);
}

export async function resolveAnswerQuestion(
  input: ResolveAnswerInput,
  options?: AnswersApiOptions,
): Promise<ResolveAnswerResponse> {
  const payload = await requestJson(
    '/api/answers/resolve',
    {
      method: 'POST',
      headers: buildHeaders(options, true, true),
      body: JSON.stringify(input),
    },
    options,
    true,
  );
  return parseResolveAnswerResponse(payload);
}

export async function submitAnswer(
  input: SubmitAnswerInput,
  options?: AnswersApiOptions,
): Promise<SubmitAnswerResponse> {
  return requestParsedMutation(
    '/api/answers/submit',
    {
      method: 'POST',
      headers: buildHeaders(options, true, true),
      body: JSON.stringify(input),
    },
    parseSubmitAnswerResponse,
    options,
  );
}

export async function editSavedAnswer(
  meaningKey: AnswerMeaningKey,
  input: EditSavedAnswerInput,
  options?: AnswersApiOptions,
): Promise<EditSavedAnswerResponse> {
  return requestParsedMutation(
    `/api/answers/${encodeURIComponent(meaningKey)}`,
    {
      method: 'PATCH',
      headers: buildHeaders(options, true, true),
      body: JSON.stringify(input),
    },
    parseEditSavedAnswerResponse,
    options,
  );
}

export async function deleteSavedAnswer(
  meaningKey: AnswerMeaningKey,
  input: DeleteSavedAnswerInput,
  options?: AnswersApiOptions,
): Promise<DeleteSavedAnswerResponse> {
  return requestParsedMutation(
    `/api/answers/${encodeURIComponent(meaningKey)}`,
    {
      method: 'DELETE',
      headers: buildHeaders(options, true, true),
      body: JSON.stringify(input),
    },
    parseDeleteSavedAnswerResponse,
    options,
  );
}
