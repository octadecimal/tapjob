import {
  apiProfileErrorSchema,
  operationKeySchema,
  profileMutationResponseSchema,
  profileResponseSchema,
  validateResumeFileName,
  type OperationKey,
  type ProfileErrorCode,
  type ProfileMutationResponse,
  type ProfileResponse,
  type SaveProfileStepInput,
} from '@tapjob/shared';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  refreshSessionInBackground,
  type BackgroundSessionRefreshResult,
} from '../../identity';

export type ProfileRequestAuthProvider = (
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
) => Readonly<Record<string, string>> | Promise<Readonly<Record<string, string>>>;

export type ProfileUnauthorizedHandler = (expectedGeneration: number) => void;
export type ProfileBackgroundRefreshProvider = () => Promise<BackgroundSessionRefreshResult>;

const defaultSessionAuthProvider: ProfileRequestAuthProvider = (method) => {
  const headers: Record<string, string> = {
    'x-tapjob-requested-with': 'fetch',
  };
  if (method !== 'GET') {
    const csrfToken = getSessionCsrfToken();
    if (csrfToken !== null && csrfToken.length > 0) {
      headers['x-tapjob-csrf'] = csrfToken;
    }
  }
  return headers;
};

let configuredAuthProvider: ProfileRequestAuthProvider | null = null;
let configuredUnauthorizedHandler: ProfileUnauthorizedHandler | null = null;
let configuredBackgroundRefreshProvider: ProfileBackgroundRefreshProvider | null = null;

/**
 * Injectable client seam for tests or custom auth adapters; by default binds
 * directly to the merged identity store's active session CSRF token.
 */
export function configureProfileRequestAuth(provider: ProfileRequestAuthProvider | null): void {
  configuredAuthProvider = provider;
}

export function configureProfileUnauthorizedHandler(
  handler: ProfileUnauthorizedHandler | null,
): void {
  configuredUnauthorizedHandler = handler;
}

export function configureProfileBackgroundRefresh(
  provider: ProfileBackgroundRefreshProvider | null,
): void {
  configuredBackgroundRefreshProvider = provider;
}

async function resolveAuthHeaders(
  method: 'GET' | 'PUT' | 'POST' | 'DELETE',
): Promise<Readonly<Record<string, string>>> {
  const provider = configuredAuthProvider ?? defaultSessionAuthProvider;
  return await provider(method);
}

async function resolveBackgroundRefresh(): Promise<BackgroundSessionRefreshResult> {
  const provider = configuredBackgroundRefreshProvider ?? refreshSessionInBackground;
  return await provider();
}

export class ProfileApiError extends Error {
  public readonly code: ProfileErrorCode | 'CSRF_REFRESHED' | 'NETWORK_ERROR' | 'UNKNOWN_ERROR';
  public readonly status: number;
  public readonly fieldErrors?: Readonly<Record<string, string>>;
  public readonly retryable: boolean;

  public constructor(options: {
    readonly code: ProfileErrorCode | 'CSRF_REFRESHED' | 'NETWORK_ERROR' | 'UNKNOWN_ERROR';
    readonly status: number;
    readonly message: string;
    readonly fieldErrors?: Readonly<Record<string, string>>;
    readonly retryable: boolean;
  }) {
    super(options.message);
    this.name = 'ProfileApiError';
    this.code = options.code;
    this.status = options.status;
    this.retryable = options.retryable;
    if (options.fieldErrors !== undefined) {
      this.fieldErrors = options.fieldErrors;
    }
  }
}

export function createOperationKey(prefix: string): OperationKey {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${String(Date.now())}_${Math.random().toString(16).slice(2, 14)}`;
  return operationKeySchema.parse(`${prefix}_${randomPart}`);
}

export function resolveResumeUploadContentType(file: Pick<File, 'name' | 'type'>): string {
  const trimmedType = file.type.trim();
  if (trimmedType.length > 0) {
    return trimmedType;
  }
  return validateResumeFileName(file.name).ok ? 'application/pdf' : 'application/octet-stream';
}

function extractNestMessage(raw: unknown): string | undefined {
  if (raw === null || typeof raw !== 'object' || !('message' in raw)) {
    return undefined;
  }
  const msg = raw.message;
  if (typeof msg === 'string' && msg.trim().length > 0) {
    return msg;
  }
  if (Array.isArray(msg) && typeof msg[0] === 'string' && msg[0].trim().length > 0) {
    return msg[0];
  }
  return undefined;
}

function isCsrfRejectionMessage(message: string | undefined): boolean {
  return message?.toLowerCase().includes('csrf') ?? false;
}

async function parseErrorResponse(
  response: Response,
  options: {
    readonly method: 'GET' | 'PUT' | 'POST' | 'DELETE';
    readonly startGeneration: number;
  },
): Promise<ProfileApiError> {
  const status = response.status;
  // 401/403/4xx client & permission errors are never automatically retryable.
  const retryable = status >= 500 || status === 408 || status === 429;
  let nestMessage: string | undefined;
  let structuredError:
    | {
        readonly code: ProfileErrorCode;
        readonly message: string;
        readonly fieldErrors?: Readonly<Record<string, string>>;
      }
    | undefined;

  try {
    const raw: unknown = await response.json();
    const parsed = apiProfileErrorSchema.safeParse(raw);
    if (parsed.success) {
      structuredError = {
        code: parsed.data.code,
        message: parsed.data.message,
        ...(parsed.data.fieldErrors !== undefined ? { fieldErrors: parsed.data.fieldErrors } : {}),
      };
    } else {
      nestMessage = extractNestMessage(raw);
    }
  } catch {
    // Fall through to generic status message.
  }

  if (status === 401) {
    configuredUnauthorizedHandler?.(options.startGeneration);
    return new ProfileApiError({
      code: 'UNAUTHORIZED',
      status,
      message: structuredError?.message ?? nestMessage ?? 'Sign in to view or edit your profile.',
      retryable: false,
    });
  }

  if (status === 403) {
    const errorMessage = structuredError?.message ?? nestMessage;
    if (options.method !== 'GET' && isCsrfRejectionMessage(errorMessage)) {
      const refreshed = await resolveBackgroundRefresh();
      if (refreshed.ok && refreshed.authenticated && refreshed.tokenChanged) {
        // Background refresh succeeded without transitioning auth store to 'loading'
        // (preserving mounted form drafts) and without auto-retrying the mutation.
        return new ProfileApiError({
          code: 'CSRF_REFRESHED',
          status: 403,
          message: 'Your security token was refreshed. Review your changes and try again.',
          retryable: true,
        });
      }
      if (refreshed.ok && !refreshed.authenticated) {
        configuredUnauthorizedHandler?.(options.startGeneration);
        return new ProfileApiError({
          code: 'UNAUTHORIZED',
          status: 401,
          message: 'Your session expired. Please sign in again.',
          retryable: false,
        });
      }
    }

    return new ProfileApiError({
      code: structuredError?.code ?? 'FORBIDDEN',
      status,
      message:
        errorMessage ??
        'You do not have permission to make this change, or your session check failed. Refresh the page and sign in again.',
      ...(structuredError?.fieldErrors !== undefined
        ? { fieldErrors: structuredError.fieldErrors }
        : {}),
      retryable: false,
    });
  }

  if (structuredError !== undefined) {
    return new ProfileApiError({
      code: structuredError.code,
      status,
      message: structuredError.message,
      ...(structuredError.fieldErrors !== undefined
        ? { fieldErrors: structuredError.fieldErrors }
        : {}),
      retryable,
    });
  }

  if (status === 413) {
    return new ProfileApiError({
      code: 'PDF_TOO_LARGE',
      status,
      message: nestMessage ?? 'This PDF is too large. Choose a file that is 5 MB or smaller.',
      retryable: false,
    });
  }

  return new ProfileApiError({
    code: 'UNKNOWN_ERROR',
    status,
    message: 'Something went wrong while saving. Your text is still here — try again.',
    retryable,
  });
}

async function performFetch(
  input: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(input, {
      credentials: 'same-origin',
      ...init,
    });
  } catch {
    throw new ProfileApiError({
      code: 'NETWORK_ERROR',
      status: 0,
      message:
        'Could not reach Tapjob. Your changes are still here — check your connection and try again.',
      retryable: true,
    });
  }
}

export async function fetchProfile(fetchImpl: typeof fetch = fetch): Promise<ProfileResponse> {
  const startGeneration = getSessionGeneration();
  const authHeaders = await resolveAuthHeaders('GET');
  const response = await performFetch(
    '/api/profile',
    {
      method: 'GET',
      cache: 'no-store',
      headers: {
        ...authHeaders,
        Accept: 'application/json',
      },
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response, { method: 'GET', startGeneration });
  }

  const raw: unknown = await response.json();
  return profileResponseSchema.parse(raw);
}

export async function saveProfileStep(
  input: SaveProfileStepInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ProfileMutationResponse> {
  const startGeneration = getSessionGeneration();
  const authHeaders = await resolveAuthHeaders('PUT');
  const response = await performFetch(
    `/api/profile/steps/${encodeURIComponent(input.step)}`,
    {
      method: 'PUT',
      headers: {
        ...authHeaders,
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response, { method: 'PUT', startGeneration });
  }

  const raw: unknown = await response.json();
  return profileMutationResponseSchema.parse(raw);
}

export async function uploadResumePdf(
  input: {
    readonly file: File;
    readonly operationKey: OperationKey;
    readonly expectedRevision?: number;
    readonly mode?: 'setup' | 'edit';
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProfileMutationResponse> {
  const startGeneration = getSessionGeneration();
  const authHeaders = await resolveAuthHeaders('POST');
  const headers: Record<string, string> = {
    ...authHeaders,
    Accept: 'application/json',
    'Content-Type': resolveResumeUploadContentType(input.file),
    'X-Tapjob-Filename': encodeURIComponent(input.file.name),
    'X-Tapjob-Operation-Key': input.operationKey,
    'X-Tapjob-Mode': input.mode ?? 'setup',
  };
  if (input.expectedRevision !== undefined) {
    headers['X-Tapjob-Expected-Revision'] = String(input.expectedRevision);
  }

  const response = await performFetch(
    '/api/profile/resume',
    {
      method: 'POST',
      headers,
      body: input.file,
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response, { method: 'POST', startGeneration });
  }

  const raw: unknown = await response.json();
  return profileMutationResponseSchema.parse(raw);
}

export async function deleteResumePdf(
  input: {
    readonly operationKey: OperationKey;
    readonly expectedRevision?: number;
  },
  fetchImpl: typeof fetch = fetch,
): Promise<ProfileMutationResponse> {
  const startGeneration = getSessionGeneration();
  const authHeaders = await resolveAuthHeaders('DELETE');
  const headers: Record<string, string> = {
    ...authHeaders,
    Accept: 'application/json',
    'X-Tapjob-Operation-Key': input.operationKey,
  };
  if (input.expectedRevision !== undefined) {
    headers['X-Tapjob-Expected-Revision'] = String(input.expectedRevision);
  }

  const response = await performFetch(
    '/api/profile/resume',
    {
      method: 'DELETE',
      headers,
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response, { method: 'DELETE', startGeneration });
  }

  const raw: unknown = await response.json();
  return profileMutationResponseSchema.parse(raw);
}
