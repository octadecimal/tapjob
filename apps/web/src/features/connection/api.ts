import {
  connectionStatusResponseSchema,
  consentDecisionResponseSchema,
  consentPreviewResponseSchema,
  revokeGrantResponseSchema,
  skipConnectionResponseSchema,
  type ConnectionStatusResponse,
  type ConsentDecisionResponse,
  type ConsentPreviewResponse,
  type McpGrantId,
  type RevokeGrantResponse,
  type SkipConnectionResponse,
} from '@tapjob/shared';

async function readErrorMessage(response: Response, fallback: string): Promise<string> {
  try {
    const payload: unknown = await response.json();
    if (
      payload !== null &&
      typeof payload === 'object' &&
      'message' in payload &&
      typeof payload.message === 'string' &&
      payload.message.trim().length > 0
    ) {
      return payload.message;
    }
  } catch {
    // Ignore non-JSON error bodies
  }
  return fallback;
}

export async function fetchConnectionStatus(): Promise<ConnectionStatusResponse> {
  const response = await fetch('/api/mcp/connection', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load ChatGPT connection status.'));
  }
  const payload: unknown = await response.json();
  return connectionStatusResponseSchema.parse(payload);
}

export async function skipConnectionRequest(csrfToken: string): Promise<SkipConnectionResponse> {
  const response = await fetch('/api/mcp/connection/skip', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      'x-tapjob-csrf': csrfToken,
    },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not save your skip choice right now.'));
  }
  const payload: unknown = await response.json();
  return skipConnectionResponseSchema.parse(payload);
}

export async function revokeConnectionGrant(
  grantId: McpGrantId,
  csrfToken: string,
): Promise<RevokeGrantResponse> {
  const response = await fetch(`/api/mcp/grants/${encodeURIComponent(grantId)}/revoke`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      'x-tapjob-csrf': csrfToken,
    },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not disconnect ChatGPT right now.'));
  }
  const payload: unknown = await response.json();
  return revokeGrantResponseSchema.parse(payload);
}

export async function fetchConsentPreview(resumeId: string): Promise<ConsentPreviewResponse> {
  const response = await fetch(`/api/mcp/oauth/consent/${encodeURIComponent(resumeId)}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(
        response,
        'This authorization request has expired or is no longer valid.',
      ),
    );
  }
  const payload: unknown = await response.json();
  return consentPreviewResponseSchema.parse(payload);
}

export async function submitConsentDecisionRequest(
  resumeId: string,
  decision: 'allow' | 'deny',
  csrfToken: string,
): Promise<ConsentDecisionResponse> {
  const response = await fetch(
    `/api/mcp/oauth/consent/${encodeURIComponent(resumeId)}/decision`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'x-tapjob-csrf': csrfToken,
      },
      body: JSON.stringify({ decision }),
    },
  );
  if (!response.ok) {
    throw new Error(
      await readErrorMessage(response, 'Could not record your decision. Please try again.'),
    );
  }
  const payload: unknown = await response.json();
  return consentDecisionResponseSchema.parse(payload);
}
