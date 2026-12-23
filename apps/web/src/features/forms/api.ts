import {
  formAttemptMutationResponseSchema,
  formAttemptViewSchema,
  formsApiErrorPayloadSchema,
  parseOperationKey,
  recordFormStatusResponseSchema,
  type CancelFormAttemptInput,
  type CompleteSimulationInput,
  type FormAttemptId,
  type FormAttemptMutationResponse,
  type FormAttemptView,
  type OperationKey,
  type PauseFormAttemptInput,
  type RecordFormStatusResponse,
  type RecordId,
  type RestartFormAttemptInput,
  type ResumeFormAttemptInput,
  type StartFormAttemptInput,
  type VerifyFormReceiptInput,
} from '@tapjob/shared';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  invalidateStaleSession,
  refreshSessionInBackground,
  type BackgroundSessionRefreshResult,
} from '../identity';

export type FormsFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface FormsApiOptions {
  readonly fetchImpl?: FormsFetchLike;
  readonly getCsrfToken?: () => string | null;
  readonly getSessionGeneration?: () => number;
  readonly onUnauthorized?: (expectedGeneration: number) => void;
  readonly refreshSessionInBackground?: () => Promise<BackgroundSessionRefreshResult>;
}

export class FormsApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  public constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'FormsApiError';
    this.status = status;
    this.code = code;
  }
}

export function createFormsOperationKey(prefix: string): OperationKey {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '').slice(0, 16)
      : `${String(Date.now())}_${Math.random().toString(36).slice(2, 10)}`;
  return parseOperationKey(`${prefix}_${randomPart}`);
}

export function getAttemptOriginalPdfUrl(attemptId: FormAttemptId): string {
  return `/api/forms/attempts/${encodeURIComponent(attemptId)}/original-pdf`;
}

function isCsrfFailure(status: number, message: string): boolean {
  return status === 403 && /csrf/i.test(message);
}

async function requestFormsJson<T>(
  url: string,
  parse: (value: unknown) => T,
  init?: RequestInit,
  requiresCsrf = false,
  options?: FormsApiOptions,
): Promise<T> {
  const fetchImpl =
    options?.fetchImpl ?? ((input: string, reqInit?: RequestInit) => fetch(input, reqInit));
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

  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (requiresCsrf) {
    const csrfToken =
      options?.getCsrfToken !== undefined ? options.getCsrfToken() : getSessionCsrfToken();
    if (csrfToken !== null && csrfToken.trim().length > 0) {
      headers.set('X-Tapjob-CSRF', csrfToken);
    }
  }

  let response: Response;
  try {
    response = await fetchImpl(url, {
      ...init,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
    });
  } catch {
    throw new FormsApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach Tapjob. Your current view and drafts are preserved — try again.',
    );
  }

  if (!response.ok) {
    let code =
      response.status === 401
        ? 'UNAUTHORIZED'
        : response.status === 403
          ? 'FORBIDDEN'
          : 'HTTP_ERROR';
    let message =
      response.status === 401
        ? 'Sign in to review and manage this form.'
        : `Request failed with status ${String(response.status)}.`;

    try {
      const parsedErr = formsApiErrorPayloadSchema.safeParse(await response.json());
      if (parsedErr.success) {
        if (parsedErr.data.code !== undefined) {
          code = parsedErr.data.code;
        }
        if (parsedErr.data.message !== undefined) {
          message = parsedErr.data.message;
        }
      }
    } catch {
      // Retain default message when error payload is not JSON.
    }

    if (response.status === 401) {
      notifyUnauthorized();
      throw new FormsApiError(401, 'UNAUTHORIZED', message);
    }

    if (requiresCsrf && isCsrfFailure(response.status, message)) {
      const refreshFn =
        options?.refreshSessionInBackground ??
        (options?.fetchImpl === undefined ? refreshSessionInBackground : undefined);
      if (refreshFn !== undefined) {
        const refreshed = await refreshFn();
        if (refreshed.ok && refreshed.authenticated && refreshed.tokenChanged) {
          throw new FormsApiError(
            403,
            'CSRF_REFRESHED',
            'Your security token was refreshed. Your current details are still here — review and try again.',
          );
        }
      }
    }

    throw new FormsApiError(response.status, code, message);
  }

  const raw: unknown = await response.json();
  return parse(raw);
}

export async function fetchRecordFormStatusApi(
  recordId: RecordId,
  signal?: AbortSignal,
  options?: FormsApiOptions,
): Promise<RecordFormStatusResponse> {
  return await requestFormsJson(
    `/api/forms/records/${encodeURIComponent(recordId)}`,
    (v) => recordFormStatusResponseSchema.parse(v),
    { method: 'GET', ...(signal !== undefined ? { signal } : {}) },
    false,
    options,
  );
}

export async function fetchFormAttemptApi(
  attemptId: FormAttemptId,
  signal?: AbortSignal,
  options?: FormsApiOptions,
): Promise<FormAttemptView> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}`,
    (v) => formAttemptViewSchema.parse(v),
    { method: 'GET', ...(signal !== undefined ? { signal } : {}) },
    false,
    options,
  );
}

export async function startFormAttemptApi(
  recordId: RecordId,
  input: StartFormAttemptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/records/${encodeURIComponent(recordId)}/start`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function pauseFormAttemptApi(
  attemptId: FormAttemptId,
  input: PauseFormAttemptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/pause`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function resumeFormAttemptApi(
  attemptId: FormAttemptId,
  input: ResumeFormAttemptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/resume`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function verifyFormReceiptApi(
  attemptId: FormAttemptId,
  input: VerifyFormReceiptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/verify-receipt`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function completeSimulationApi(
  attemptId: FormAttemptId,
  input: CompleteSimulationInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/complete-simulation`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function restartFormAttemptApi(
  attemptId: FormAttemptId,
  input: RestartFormAttemptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/restart`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}

export async function cancelFormAttemptApi(
  attemptId: FormAttemptId,
  input: CancelFormAttemptInput,
  options?: FormsApiOptions,
): Promise<FormAttemptMutationResponse> {
  return await requestFormsJson(
    `/api/forms/attempts/${encodeURIComponent(attemptId)}/cancel`,
    (v) => formAttemptMutationResponseSchema.parse(v),
    { method: 'POST', body: JSON.stringify(input) },
    true,
    options,
  );
}
