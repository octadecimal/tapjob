import { type HealthResponse, parseHealthResponse } from '@tapjob/shared';

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export async function fetchSameOriginHealth(
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
): Promise<HealthResponse> {
  const response = await fetchImpl('/api/health', {
    method: 'GET',
    headers: {
      Accept: 'application/json',
    },
    cache: 'no-store',
  });

  if (!response.ok) {
    throw new Error(`Health check failed with status ${String(response.status)}`);
  }

  const payload: unknown = await response.json();
  return parseHealthResponse(payload);
}
