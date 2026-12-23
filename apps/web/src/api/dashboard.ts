import {
  parseApplicationDetailResponse,
  parseApplicationsListResponse,
  parseDashboardOverviewResponse,
  parseResolveNeedsYouResponse,
  type ApplicationDetailResponse,
  type ApplicationGroup,
  type ApplicationsListResponse,
  type DashboardOverviewResponse,
  type RecordId,
  type ResolveNeedsYouInput,
  type ResolveNeedsYouResponse,
} from '@tapjob/shared';
import {
  getSessionCsrfToken,
  getSessionGeneration,
  invalidateStaleSession,
  refreshSessionInBackground,
} from '../features/identity';
import { setNeedsYouBadgeCount } from '../state/dashboard-store';

export class DashboardApiError extends Error {
  public readonly status: number;
  public readonly code: string | null;

  public constructor(message: string, status: number, code: string | null) {
    super(message);
    this.name = 'DashboardApiError';
    this.status = status;
    this.code = code;
  }
}

async function readApiError(response: Response, fallback: string): Promise<DashboardApiError> {
  let message = `${fallback} (HTTP ${String(response.status)})`;
  let code: string | null = null;
  try {
    const body: unknown = await response.json();
    if (body !== null && typeof body === 'object') {
      if ('message' in body && typeof body.message === 'string' && body.message.trim().length > 0) {
        message = body.message;
      }
      if ('code' in body && typeof body.code === 'string' && body.code.trim().length > 0) {
        code = body.code;
      }
    }
  } catch {
    // Ignore non-JSON error body
  }
  return new DashboardApiError(message, response.status, code);
}

function handleUnauthorizedResponse(startGeneration: number): void {
  if (invalidateStaleSession(startGeneration)) {
    setNeedsYouBadgeCount(0);
  }
}

function isCsrfError(error: DashboardApiError): boolean {
  return error.status === 403 && /csrf/i.test(error.message);
}

export async function fetchDashboardOverview(
  signal?: AbortSignal,
): Promise<DashboardOverviewResponse> {
  const startGeneration = getSessionGeneration();
  const response = await fetch('/api/dashboard', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 401) {
      handleUnauthorizedResponse(startGeneration);
    }
    throw await readApiError(response, 'Could not load your dashboard');
  }
  const payload: unknown = await response.json();
  return parseDashboardOverviewResponse(payload);
}

export async function fetchApplicationsList(
  group: ApplicationGroup = 'all',
  signal?: AbortSignal,
): Promise<ApplicationsListResponse> {
  const startGeneration = getSessionGeneration();
  const query = group === 'all' ? '' : `?group=${encodeURIComponent(group)}`;
  const response = await fetch(`/api/dashboard/applications${query}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 401) {
      handleUnauthorizedResponse(startGeneration);
    }
    throw await readApiError(response, 'Could not load your applications');
  }
  const payload: unknown = await response.json();
  return parseApplicationsListResponse(payload);
}

export async function fetchApplicationDetail(
  recordId: RecordId,
  signal?: AbortSignal,
): Promise<ApplicationDetailResponse> {
  const startGeneration = getSessionGeneration();
  const response = await fetch(`/api/dashboard/applications/${encodeURIComponent(recordId)}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    if (response.status === 401) {
      handleUnauthorizedResponse(startGeneration);
    }
    throw await readApiError(response, 'Could not load application details');
  }
  const payload: unknown = await response.json();
  return parseApplicationDetailResponse(payload);
}

export async function resolveNeedsYouItem(
  recordId: RecordId,
  input: ResolveNeedsYouInput,
  explicitCsrfToken?: string | null,
): Promise<ResolveNeedsYouResponse> {
  const startGeneration = getSessionGeneration();
  const csrfToken = explicitCsrfToken ?? getSessionCsrfToken();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
  if (csrfToken !== null && csrfToken.length > 0) {
    headers['x-tapjob-csrf'] = csrfToken;
  }

  const response = await fetch(
    `/api/dashboard/needs-you/${encodeURIComponent(recordId)}/resolve`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    if (response.status === 401) {
      handleUnauthorizedResponse(startGeneration);
      throw await readApiError(response, 'Your session expired. Please sign in again');
    }

    const apiError = await readApiError(response, 'Could not save your update');
    if (isCsrfError(apiError)) {
      const refreshed = await refreshSessionInBackground();
      if (refreshed.ok && refreshed.authenticated && refreshed.tokenChanged) {
        throw new DashboardApiError(
          'Your security token was refreshed. Review your update and try again.',
          403,
          'CSRF_REFRESHED',
        );
      }
      if (refreshed.ok && !refreshed.authenticated) {
        setNeedsYouBadgeCount(0);
        throw new DashboardApiError(
          'Your session expired. Please sign in again.',
          401,
          'UNAUTHENTICATED',
        );
      }
      throw new DashboardApiError(apiError.message, 403, 'FORBIDDEN_PERSISTENT');
    }

    if (apiError.status === 403) {
      throw new DashboardApiError(apiError.message, 403, 'FORBIDDEN_PERSISTENT');
    }

    throw apiError;
  }
  const payload: unknown = await response.json();
  return parseResolveNeedsYouResponse(payload);
}
