import {
  apiProfileErrorSchema,
  operationKeySchema,
  profileMutationResponseSchema,
  profileResponseSchema,
  type OperationKey,
  type ProfileErrorCode,
  type ProfileMutationResponse,
  type ProfileResponse,
  type SaveProfileStepInput,
} from '@tapjob/shared';

export class ProfileApiError extends Error {
  public readonly code: ProfileErrorCode | 'NETWORK_ERROR' | 'UNKNOWN_ERROR';
  public readonly status: number;
  public readonly fieldErrors?: Readonly<Record<string, string>>;
  public readonly retryable: boolean;

  public constructor(options: {
    readonly code: ProfileErrorCode | 'NETWORK_ERROR' | 'UNKNOWN_ERROR';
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

async function parseErrorResponse(response: Response): Promise<ProfileApiError> {
  const status = response.status;
  const retryable = status >= 500 || status === 408 || status === 429;
  try {
    const raw: unknown = await response.json();
    const parsed = apiProfileErrorSchema.safeParse(raw);
    if (parsed.success) {
      return new ProfileApiError({
        code: parsed.data.code,
        status,
        message: parsed.data.message,
        ...(parsed.data.fieldErrors !== undefined ? { fieldErrors: parsed.data.fieldErrors } : {}),
        retryable,
      });
    }
  } catch {
    // Fall through to generic status message.
  }

  if (status === 401) {
    return new ProfileApiError({
      code: 'UNAUTHORIZED',
      status,
      message: 'Sign in to view or edit your profile.',
      retryable: false,
    });
  }
  if (status === 413) {
    return new ProfileApiError({
      code: 'PDF_TOO_LARGE',
      status,
      message: 'This PDF is too large. Choose a file that is 5 MB or smaller.',
      retryable: false,
    });
  }

  return new ProfileApiError({
    code: 'UNKNOWN_ERROR',
    status,
    message: 'Something went wrong while saving. Your text is still here — try again.',
    retryable: true,
  });
}

async function performFetch(
  input: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Response> {
  try {
    return await fetchImpl(input, init);
  } catch {
    throw new ProfileApiError({
      code: 'NETWORK_ERROR',
      status: 0,
      message: 'Could not reach Tapjob. Your changes are still here — check your connection and try again.',
      retryable: true,
    });
  }
}

export async function fetchProfile(fetchImpl: typeof fetch = fetch): Promise<ProfileResponse> {
  const response = await performFetch(
    '/api/profile',
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
  }

  const raw: unknown = await response.json();
  return profileResponseSchema.parse(raw);
}

export async function saveProfileStep(
  input: SaveProfileStepInput,
  fetchImpl: typeof fetch = fetch,
): Promise<ProfileMutationResponse> {
  const response = await performFetch(
    `/api/profile/steps/${encodeURIComponent(input.step)}`,
    {
      method: 'PUT',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    },
    fetchImpl,
  );

  if (!response.ok) {
    throw await parseErrorResponse(response);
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
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': input.file.type || 'application/octet-stream',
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
    throw await parseErrorResponse(response);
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
  const headers: Record<string, string> = {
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
    throw await parseErrorResponse(response);
  }

  const raw: unknown = await response.json();
  return profileMutationResponseSchema.parse(raw);
}
