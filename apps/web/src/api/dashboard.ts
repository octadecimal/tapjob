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

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (
      body !== null &&
      typeof body === 'object' &&
      'message' in body &&
      typeof body.message === 'string' &&
      body.message.trim().length > 0
    ) {
      return body.message;
    }
  } catch {
    // Ignore non-JSON error body
  }
  return `${fallback} (HTTP ${String(response.status)})`;
}

export async function fetchDashboardOverview(
  signal?: AbortSignal,
): Promise<DashboardOverviewResponse> {
  const response = await fetch('/api/dashboard', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load your dashboard'));
  }
  const payload: unknown = await response.json();
  return parseDashboardOverviewResponse(payload);
}

export async function fetchApplicationsList(
  group: ApplicationGroup = 'all',
  signal?: AbortSignal,
): Promise<ApplicationsListResponse> {
  const query = group === 'all' ? '' : `?group=${encodeURIComponent(group)}`;
  const response = await fetch(`/api/dashboard/applications${query}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load your applications'));
  }
  const payload: unknown = await response.json();
  return parseApplicationsListResponse(payload);
}

export async function fetchApplicationDetail(
  recordId: RecordId,
  signal?: AbortSignal,
): Promise<ApplicationDetailResponse> {
  const response = await fetch(`/api/dashboard/applications/${encodeURIComponent(recordId)}`, {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(signal !== undefined ? { signal } : {}),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load application details'));
  }
  const payload: unknown = await response.json();
  return parseApplicationDetailResponse(payload);
}

export async function resolveNeedsYouItem(
  recordId: RecordId,
  input: ResolveNeedsYouInput,
): Promise<ResolveNeedsYouResponse> {
  const response = await fetch(
    `/api/dashboard/needs-you/${encodeURIComponent(recordId)}/resolve`,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(input),
    },
  );
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not save your update'));
  }
  const payload: unknown = await response.json();
  return parseResolveNeedsYouResponse(payload);
}
