import {
  openingsApiErrorPayloadSchema,
  parseDismissedOpeningsResponse,
  parseOpeningItem,
  parseOpeningListResponse,
  parseOperationKey,
  parseReadySetSnapshot,
  parseSearchOpeningsResult,
  type CreateReadySetSnapshotInput,
  type DismissedOpeningsResponse,
  type FinalizeReadySetSnapshotInput,
  type OpeningItem,
  type OpeningListResponse,
  type OpeningsFilter,
  type OperationKey,
  type ReadySetSnapshot,
  type RecordId,
  type SearchOpeningsResult,
  type SnapshotId,
  type SnapshotItemAction,
} from '@tapjob/shared';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  invalidateStaleSession,
  refreshSessionInBackground,
  type BackgroundSessionRefreshResult,
} from '../identity';

export type OpeningsFetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface OpeningsApiOptions {
  readonly fetchImpl?: OpeningsFetchLike;
  readonly getCsrfToken?: () => string | null;
  readonly getSessionGeneration?: () => number;
  readonly onUnauthorized?: (expectedGeneration: number) => void;
  readonly refreshSessionInBackground?: () => Promise<BackgroundSessionRefreshResult>;
}

export class OpeningsApiError extends Error {
  public readonly status: number;
  public readonly code: string;

  public constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'OpeningsApiError';
    this.status = status;
    this.code = code;
  }
}

export function createClientOperationKey(prefix: string): OperationKey {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replaceAll('-', '').slice(0, 16)
      : `${String(Date.now())}_${Math.random().toString(36).slice(2, 10)}`;
  return parseOperationKey(`${prefix}_${randomPart}`);
}

function isCsrfFailure(status: number, message: string): boolean {
  return status === 403 && /csrf/i.test(message);
}

async function requestJson<T>(
  url: string,
  parse: (value: unknown) => T,
  init?: RequestInit,
  requiresCsrf = false,
  options?: OpeningsApiOptions,
): Promise<T> {
  const fetchImpl = options?.fetchImpl ?? ((input: string, reqInit?: RequestInit) => fetch(input, reqInit));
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
    throw new OpeningsApiError(
      0,
      'NETWORK_ERROR',
      'Could not reach Tapjob. Your current view is preserved — try again.',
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
        ? 'Sign in to view and manage your openings.'
        : `Request failed with status ${String(response.status)}.`;

    try {
      const parsedError = openingsApiErrorPayloadSchema.safeParse(await response.json());
      if (parsedError.success) {
        if (parsedError.data.code !== undefined) {
          code = parsedError.data.code;
        }
        if (parsedError.data.message !== undefined) {
          message = parsedError.data.message;
        }
      }
    } catch {
      // Keep fallback message when response body is not JSON.
    }

    if (response.status === 401) {
      notifyUnauthorized();
      throw new OpeningsApiError(401, 'UNAUTHORIZED', message);
    }

    if (requiresCsrf && isCsrfFailure(response.status, message)) {
      const refreshFn =
        options?.refreshSessionInBackground ??
        (options?.fetchImpl === undefined ? refreshSessionInBackground : undefined);
      if (refreshFn !== undefined) {
        const refreshed = await refreshFn();
        if (refreshed.ok && refreshed.authenticated && refreshed.tokenChanged) {
          // Never silently auto-retry mutations; preserve state and let the user confirm retry.
          throw new OpeningsApiError(
            403,
            'CSRF_REFRESHED',
            'Your security token was refreshed. Your current selection is still here — try again.',
          );
        }
        if (refreshed.ok && !refreshed.authenticated) {
          notifyUnauthorized();
          throw new OpeningsApiError(
            401,
            'UNAUTHORIZED',
            'Your session expired. Sign in again to continue.',
          );
        }
      }
    }

    throw new OpeningsApiError(response.status, code, message);
  }

  const body: unknown = await response.json();
  return parse(body);
}

export async function fetchOpenings(
  filter: OpeningsFilter = 'all',
  options?: OpeningsApiOptions,
): Promise<OpeningListResponse> {
  const query = filter === 'all' ? '' : `?filter=${encodeURIComponent(filter)}`;
  return requestJson(`/api/openings${query}`, parseOpeningListResponse, undefined, false, options);
}

export async function fetchDismissedOpenings(
  options?: OpeningsApiOptions,
): Promise<DismissedOpeningsResponse> {
  return requestJson('/api/openings/dismissed', parseDismissedOpeningsResponse, undefined, false, options);
}

export async function fetchOpeningDetail(
  recordId: RecordId,
  options?: OpeningsApiOptions,
): Promise<OpeningItem> {
  return requestJson(
    `/api/openings/${encodeURIComponent(recordId)}`,
    parseOpeningItem,
    undefined,
    false,
    options,
  );
}

export async function searchControlledCatalog(
  operationKey: OperationKey,
  inferredRoles?: readonly string[],
  options?: OpeningsApiOptions,
): Promise<SearchOpeningsResult> {
  return requestJson(
    '/api/openings/search',
    parseSearchOpeningsResult,
    {
      method: 'POST',
      body: JSON.stringify({
        operationKey,
        ...(inferredRoles !== undefined ? { inferredRoles } : {}),
      }),
    },
    true,
    options,
  );
}

export async function recheckOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
  options?: OpeningsApiOptions,
): Promise<OpeningItem> {
  return requestJson(
    `/api/openings/${encodeURIComponent(recordId)}/recheck`,
    parseOpeningItem,
    {
      method: 'POST',
      body: JSON.stringify({ operationKey }),
    },
    true,
    options,
  );
}

export async function dismissOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
  reason?: string,
  options?: OpeningsApiOptions,
): Promise<OpeningItem> {
  return requestJson(
    `/api/openings/${encodeURIComponent(recordId)}/dismiss`,
    parseOpeningItem,
    {
      method: 'POST',
      body: JSON.stringify({
        operationKey,
        ...(reason !== undefined ? { reason } : {}),
      }),
    },
    true,
    options,
  );
}

export async function restoreOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
  options?: OpeningsApiOptions,
): Promise<OpeningItem> {
  return requestJson(
    `/api/openings/${encodeURIComponent(recordId)}/restore`,
    parseOpeningItem,
    {
      method: 'POST',
      body: JSON.stringify({ operationKey }),
    },
    true,
    options,
  );
}

export async function createReadySetSnapshotApi(
  input: CreateReadySetSnapshotInput,
  options?: OpeningsApiOptions,
): Promise<ReadySetSnapshot> {
  return requestJson(
    '/api/openings/snapshots',
    parseReadySetSnapshot,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    true,
    options,
  );
}

export async function fetchReadySetSnapshotApi(
  snapshotId: SnapshotId,
  options?: OpeningsApiOptions,
): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}`,
    parseReadySetSnapshot,
    undefined,
    false,
    options,
  );
}

export async function updateReadySetSnapshotItemApi(
  snapshotId: SnapshotId,
  params: {
    readonly expectedVersion: number;
    readonly recordId: RecordId;
    readonly action: SnapshotItemAction;
    readonly operationKey: OperationKey;
  },
  options?: OpeningsApiOptions,
): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}/items`,
    parseReadySetSnapshot,
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
    true,
    options,
  );
}

export async function finalizeReadySetSnapshotApi(
  snapshotId: SnapshotId,
  input: FinalizeReadySetSnapshotInput,
  options?: OpeningsApiOptions,
): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}/finalize`,
    parseReadySetSnapshot,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
    true,
    options,
  );
}
