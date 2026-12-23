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

async function requestJson<T>(
  url: string,
  parse: (value: unknown) => T,
  init?: RequestInit,
): Promise<T> {
  const headers = new Headers(init?.headers);
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (init?.body !== undefined && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, {
    ...init,
    headers,
  });

  if (!response.ok) {
    let code = 'HTTP_ERROR';
    let message = `Request failed with status ${String(response.status)}.`;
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
      // Keep default message when response body is not JSON.
    }
    throw new OpeningsApiError(response.status, code, message);
  }

  const body: unknown = await response.json();
  return parse(body);
}

export async function fetchOpenings(filter: OpeningsFilter = 'all'): Promise<OpeningListResponse> {
  const query = filter === 'all' ? '' : `?filter=${encodeURIComponent(filter)}`;
  return requestJson(`/api/openings${query}`, parseOpeningListResponse);
}

export async function fetchDismissedOpenings(): Promise<DismissedOpeningsResponse> {
  return requestJson('/api/openings/dismissed', parseDismissedOpeningsResponse);
}

export async function fetchOpeningDetail(recordId: RecordId): Promise<OpeningItem> {
  return requestJson(`/api/openings/${encodeURIComponent(recordId)}`, parseOpeningItem);
}

export async function searchControlledCatalog(
  operationKey: OperationKey,
  inferredRoles?: readonly string[],
): Promise<SearchOpeningsResult> {
  return requestJson('/api/openings/search', parseSearchOpeningsResult, {
    method: 'POST',
    body: JSON.stringify({
      operationKey,
      ...(inferredRoles !== undefined ? { inferredRoles } : {}),
    }),
  });
}

export async function recheckOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
): Promise<OpeningItem> {
  return requestJson(`/api/openings/${encodeURIComponent(recordId)}/recheck`, parseOpeningItem, {
    method: 'POST',
    body: JSON.stringify({ operationKey }),
  });
}

export async function dismissOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
  reason?: string,
): Promise<OpeningItem> {
  return requestJson(`/api/openings/${encodeURIComponent(recordId)}/dismiss`, parseOpeningItem, {
    method: 'POST',
    body: JSON.stringify({
      operationKey,
      ...(reason !== undefined ? { reason } : {}),
    }),
  });
}

export async function restoreOpeningApi(
  recordId: RecordId,
  operationKey: OperationKey,
): Promise<OpeningItem> {
  return requestJson(`/api/openings/${encodeURIComponent(recordId)}/restore`, parseOpeningItem, {
    method: 'POST',
    body: JSON.stringify({ operationKey }),
  });
}

export async function createReadySetSnapshotApi(
  input: CreateReadySetSnapshotInput,
): Promise<ReadySetSnapshot> {
  return requestJson('/api/openings/snapshots', parseReadySetSnapshot, {
    method: 'POST',
    body: JSON.stringify(input),
  });
}

export async function fetchReadySetSnapshotApi(snapshotId: SnapshotId): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}`,
    parseReadySetSnapshot,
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
): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}/items`,
    parseReadySetSnapshot,
    {
      method: 'POST',
      body: JSON.stringify(params),
    },
  );
}

export async function finalizeReadySetSnapshotApi(
  snapshotId: SnapshotId,
  input: FinalizeReadySetSnapshotInput,
): Promise<ReadySetSnapshot> {
  return requestJson(
    `/api/openings/snapshots/${encodeURIComponent(snapshotId)}/finalize`,
    parseReadySetSnapshot,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}
