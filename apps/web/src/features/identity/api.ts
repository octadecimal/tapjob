import {
  authErrorCodeSchema,
  authSessionResponseSchema,
  createInvitationResponseSchema,
  invitationPreviewResponseSchema,
  operatorAccountsListResponseSchema,
  operatorAccountViewSchema,
  operatorInvitationsListResponseSchema,
  operatorInvitationViewSchema,
  startGoogleSignInResponseSchema,
  type AccountStatus,
  type AuthErrorCode,
  type AuthSessionResponse,
  type CreateInvitationInput,
  type CreateInvitationResponse,
  type InvitationId,
  type InvitationPreviewResponse,
  type OperatorAccountView,
  type OperatorInvitationView,
  type ParticipantId,
  type StartGoogleSignInInput,
  type StartGoogleSignInResponse,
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

const AUTH_ERROR_MESSAGES: Record<AuthErrorCode, string> = {
  cancelled: 'Google sign-in was cancelled. Try again whenever you’re ready.',
  invalid_callback: 'We couldn’t verify your sign-in response. Please try signing in again.',
  no_account:
    'No Tapjob account was found for that Google sign-in. New to Tapjob? You need an invitation link to start.',
  account_disabled: 'This Tapjob account is currently disabled. Ask your organizer for help.',
  invite_invalid: 'That invitation link isn’t valid. Ask your organizer for a new link.',
  invite_used:
    'That invitation has already been used. If you already have an account, sign in with Google below.',
  invite_revoked: 'That invitation was revoked. Ask your organizer for a new link.',
  invite_expired: 'That invitation has expired. Ask your organizer for a new link.',
  already_registered:
    'That Google account already has a Tapjob account. Sign in with Google below instead.',
  provider_unavailable: 'Google sign-in isn’t configured right now. Please try again later.',
};

export function formatAuthErrorMessage(rawCode: string | null | undefined): string | null {
  if (rawCode === null || rawCode === undefined || rawCode.trim().length === 0) {
    return null;
  }
  const parsed = authErrorCodeSchema.safeParse(rawCode.trim());
  if (!parsed.success) {
    return null;
  }
  return AUTH_ERROR_MESSAGES[parsed.data];
}

export async function fetchAuthSession(): Promise<AuthSessionResponse> {
  const response = await fetch('/api/auth/session', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Unable to check your sign-in status.'));
  }
  const payload: unknown = await response.json();
  return authSessionResponseSchema.parse(payload);
}

export async function previewInvitationToken(
  token?: string,
  returnTo?: string,
): Promise<InvitationPreviewResponse> {
  const body: { token?: string; returnTo?: string } = {};
  if (token !== undefined && token.trim().length > 0) {
    body.token = token.trim();
  }
  if (returnTo !== undefined && returnTo.trim().length > 0) {
    body.returnTo = returnTo.trim();
  }
  const response = await fetch('/api/auth/invitations/preview', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Unable to check this invitation link.'));
  }
  const payload: unknown = await response.json();
  return invitationPreviewResponseSchema.parse(payload);
}

export async function startGoogleSignInRequest(
  input: StartGoogleSignInInput,
): Promise<StartGoogleSignInResponse> {
  const response = await fetch('/api/auth/google/start', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-tapjob-requested-with': 'fetch',
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not start Google sign-in.'));
  }
  const payload: unknown = await response.json();
  return startGoogleSignInResponseSchema.parse(payload);
}

export async function signOutSession(csrfToken: string): Promise<void> {
  const response = await fetch('/api/auth/sign-out', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      'x-tapjob-csrf': csrfToken,
    },
  });
  // Treat 401 as already signed out so expired/revoked sessions clear cleanly.
  if (response.status === 401) {
    return;
  }
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not sign out right now.'));
  }
}

export async function fetchOperatorAccounts(): Promise<OperatorAccountView[]> {
  const response = await fetch('/api/admin/accounts', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load accounts.'));
  }
  const payload: unknown = await response.json();
  return operatorAccountsListResponseSchema.parse(payload).accounts;
}

export async function updateOperatorAccountStatus(
  participantId: ParticipantId,
  status: AccountStatus,
  csrfToken: string,
): Promise<OperatorAccountView> {
  const response = await fetch(`/api/admin/accounts/${encodeURIComponent(participantId)}`, {
    method: 'PATCH',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-tapjob-csrf': csrfToken,
    },
    body: JSON.stringify({ status }),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not update account status.'));
  }
  const payload: unknown = await response.json();
  return operatorAccountViewSchema.parse(payload);
}

export async function fetchOperatorInvitations(): Promise<OperatorInvitationView[]> {
  const response = await fetch('/api/admin/invitations', {
    method: 'GET',
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not load invitations.'));
  }
  const payload: unknown = await response.json();
  return operatorInvitationsListResponseSchema.parse(payload).invitations;
}

export async function createOperatorInvitation(
  input: CreateInvitationInput,
  csrfToken: string,
): Promise<CreateInvitationResponse> {
  const response = await fetch('/api/admin/invitations', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      'x-tapjob-csrf': csrfToken,
    },
    body: JSON.stringify(input),
  });
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not create invitation.'));
  }
  const payload: unknown = await response.json();
  return createInvitationResponseSchema.parse(payload);
}

export async function revokeOperatorInvitation(
  invitationId: InvitationId,
  csrfToken: string,
): Promise<OperatorInvitationView> {
  const response = await fetch(
    `/api/admin/invitations/${encodeURIComponent(invitationId)}/revoke`,
    {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        accept: 'application/json',
        'x-tapjob-csrf': csrfToken,
      },
    },
  );
  if (!response.ok) {
    throw new Error(await readErrorMessage(response, 'Could not revoke invitation.'));
  }
  const payload: unknown = await response.json();
  return operatorInvitationViewSchema.parse(payload);
}
