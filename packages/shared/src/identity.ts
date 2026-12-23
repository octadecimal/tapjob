import { z } from 'zod';

export const PARTICIPANT_ROLES = ['participant', 'operator'] as const;
export type ParticipantRole = (typeof PARTICIPANT_ROLES)[number];

export const AUTH_SOURCES = ['web_session', 'mcp_grant'] as const;
export type AuthSource = (typeof AUTH_SOURCES)[number];

export const ACCOUNT_STATUSES = ['active', 'disabled'] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

export const INVITATION_STATUSES = ['active', 'redeemed', 'revoked', 'expired'] as const;
export type InvitationStatus = (typeof INVITATION_STATUSES)[number];

export const AUTH_PROVIDER_MODES = ['google', 'fake'] as const;
export type AuthProviderMode = (typeof AUTH_PROVIDER_MODES)[number];

export const AUTH_ERROR_CODES = [
  'cancelled',
  'invalid_callback',
  'no_account',
  'account_disabled',
  'invite_invalid',
  'invite_used',
  'invite_revoked',
  'invite_expired',
  'already_registered',
  'provider_unavailable',
] as const;
export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export const GOOGLE_IDENTITY_ONLY_SCOPES = ['openid', 'email', 'profile'] as const;
export type GoogleIdentityOnlyScope = (typeof GOOGLE_IDENTITY_ONLY_SCOPES)[number];

const ALLOWED_IDENTITY_SCOPE_SET = new Set<string>(GOOGLE_IDENTITY_ONLY_SCOPES);

const STRIPPED_RETURN_QUERY_PARAMS = new Set<string>([
  'code',
  'state',
  'nonce',
  'token',
  'invite',
  'invitation',
  'session',
  'id_token',
  'access_token',
  'refresh_token',
  'autherror',
  'error',
  'error_description',
  'scope',
  'authuser',
  'hd',
  'prompt',
]);

const nonEmptyIdSchema = z
  .string()
  .trim()
  .min(1, 'Identifier must not be empty')
  .max(128, 'Identifier must be at most 128 characters')
  .regex(/^[A-Za-z0-9._:-]+$/, 'Identifier contains invalid characters');

export const participantIdSchema = nonEmptyIdSchema.brand<'ParticipantId'>();
export type ParticipantId = z.infer<typeof participantIdSchema>;

export const invitationIdSchema = nonEmptyIdSchema.brand<'InvitationId'>();
export type InvitationId = z.infer<typeof invitationIdSchema>;

export const sessionIdSchema = nonEmptyIdSchema.brand<'SessionId'>();
export type SessionId = z.infer<typeof sessionIdSchema>;

export const recordIdSchema = nonEmptyIdSchema.brand<'RecordId'>();
export type RecordId = z.infer<typeof recordIdSchema>;

export const postingIdSchema = nonEmptyIdSchema.brand<'PostingId'>();
export type PostingId = z.infer<typeof postingIdSchema>;

export const operationKeySchema = nonEmptyIdSchema.brand<'OperationKey'>();
export type OperationKey = z.infer<typeof operationKeySchema>;

export const participantRoleSchema = z.enum(PARTICIPANT_ROLES);
export const authSourceSchema = z.enum(AUTH_SOURCES);
export const accountStatusSchema = z.enum(ACCOUNT_STATUSES);
export const invitationStatusSchema = z.enum(INVITATION_STATUSES);
export const authProviderModeSchema = z.enum(AUTH_PROVIDER_MODES);
export const authErrorCodeSchema = z.enum(AUTH_ERROR_CODES);

export const authenticatedParticipantSchema = z.object({
  participantId: participantIdSchema,
  role: participantRoleSchema,
  authSource: authSourceSchema,
  subjectId: nonEmptyIdSchema,
  displayName: z.string().trim().min(1).max(160).optional(),
});

export type AuthenticatedParticipant = z.infer<typeof authenticatedParticipantSchema>;

const canonicalTimestampSchema = z.iso.datetime();

export const authSessionResponseSchema = z.discriminatedUnion('authenticated', [
  z.object({
    authenticated: z.literal(false),
    providerMode: authProviderModeSchema,
  }),
  z.object({
    authenticated: z.literal(true),
    providerMode: authProviderModeSchema,
    participant: authenticatedParticipantSchema,
    email: z.email().max(320),
    inviterDisplayName: z.string().trim().min(1).max(160).nullable(),
    csrfToken: z.string().min(16).max(256),
    sessionExpiresAt: canonicalTimestampSchema,
  }),
]);
export type AuthSessionResponse = z.infer<typeof authSessionResponseSchema>;

export const invitationPreviewStatusSchema = z.enum([
  'valid',
  'used',
  'revoked',
  'expired',
  'invalid',
]);
export type InvitationPreviewStatus = z.infer<typeof invitationPreviewStatusSchema>;

export const invitationPreviewInputSchema = z
  .object({
    token: z.string().trim().min(1).max(256),
  })
  .strict();
export type InvitationPreviewInput = z.infer<typeof invitationPreviewInputSchema>;

export const invitationPreviewResponseSchema = z.object({
  status: invitationPreviewStatusSchema,
  inviterDisplayName: z.string().trim().min(1).max(160).nullable(),
  expiresAt: canonicalTimestampSchema.nullable(),
});
export type InvitationPreviewResponse = z.infer<typeof invitationPreviewResponseSchema>;

export const startGoogleSignInInputSchema = z
  .object({
    returnTo: z.string().max(1024).optional(),
    inviteToken: z.string().trim().min(1).max(256).optional(),
  })
  .strict();
export type StartGoogleSignInInput = z.infer<typeof startGoogleSignInInputSchema>;

export const startGoogleSignInResponseSchema = z.object({
  authorizationUrl: z.string().min(1).max(4096),
});
export type StartGoogleSignInResponse = z.infer<typeof startGoogleSignInResponseSchema>;

export const operatorAccountViewSchema = z.object({
  participantId: participantIdSchema,
  role: participantRoleSchema,
  status: accountStatusSchema,
  displayName: z.string().trim().min(1).max(160),
  email: z.email().max(320),
  invitedByParticipantId: participantIdSchema.nullable(),
  createdAt: canonicalTimestampSchema,
  lastSignInAt: canonicalTimestampSchema.nullable(),
});
export type OperatorAccountView = z.infer<typeof operatorAccountViewSchema>;

export const operatorAccountsListResponseSchema = z.object({
  accounts: z.array(operatorAccountViewSchema),
});
export type OperatorAccountsListResponse = z.infer<typeof operatorAccountsListResponseSchema>;

export const operatorInvitationViewSchema = z.object({
  id: invitationIdSchema,
  status: invitationStatusSchema,
  label: z.string().trim().max(120).nullable(),
  createdByParticipantId: participantIdSchema,
  createdByDisplayName: z.string().trim().min(1).max(160),
  redeemedByParticipantId: participantIdSchema.nullable(),
  redeemedByDisplayName: z.string().trim().min(1).max(160).nullable(),
  createdAt: canonicalTimestampSchema,
  expiresAt: canonicalTimestampSchema,
  redeemedAt: canonicalTimestampSchema.nullable(),
  revokedAt: canonicalTimestampSchema.nullable(),
});
export type OperatorInvitationView = z.infer<typeof operatorInvitationViewSchema>;

export const operatorInvitationsListResponseSchema = z.object({
  invitations: z.array(operatorInvitationViewSchema),
});
export type OperatorInvitationsListResponse = z.infer<typeof operatorInvitationsListResponseSchema>;

export const createInvitationInputSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    expiresInHours: z.number().int().min(1).max(720).optional(),
  })
  .strict();
export type CreateInvitationInput = z.infer<typeof createInvitationInputSchema>;

export const createInvitationResponseSchema = z.object({
  invitation: operatorInvitationViewSchema,
  invitePath: z.string().min(1).max(512),
});
export type CreateInvitationResponse = z.infer<typeof createInvitationResponseSchema>;

export const updateAccountStatusInputSchema = z
  .object({
    status: accountStatusSchema,
  })
  .strict();
export type UpdateAccountStatusInput = z.infer<typeof updateAccountStatusInputSchema>;

export function assertIdentityOnlyScopes(scopes: readonly string[]): void {
  const normalized = scopes.map((scope) => scope.trim()).filter((scope) => scope.length > 0);
  if (!normalized.includes('openid')) {
    throw new Error('Google sign-in must include the openid scope.');
  }
  for (const scope of normalized) {
    if (!ALLOWED_IDENTITY_SCOPE_SET.has(scope)) {
      throw new Error(
        `Scope "${scope}" is forbidden; Tapjob Google sign-in is identity-only (openid, email, profile).`,
      );
    }
  }
}

export function sanitizeReturnTarget(raw: unknown, fallback = '/'): string {
  const safeFallback =
    typeof fallback === 'string' && fallback.startsWith('/') && !fallback.startsWith('//')
      ? fallback
      : '/';

  if (typeof raw !== 'string') {
    return safeFallback;
  }

  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 1024 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /[\p{Cc}\p{Cf}]/u.test(trimmed)
  ) {
    return safeFallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://tapjob.invalid');
  } catch {
    return safeFallback;
  }

  if (parsed.origin !== 'https://tapjob.invalid') {
    return safeFallback;
  }

  const pathname = parsed.pathname;
  if (
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/invite' ||
    pathname.startsWith('/invite/') ||
    pathname === '/signin' ||
    pathname.startsWith('/signin/')
  ) {
    return safeFallback;
  }

  const cleanParams = new URLSearchParams();
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!STRIPPED_RETURN_QUERY_PARAMS.has(key.toLowerCase())) {
      cleanParams.append(key, value);
    }
  }

  const query = cleanParams.toString();
  return query.length > 0 ? `${pathname}?${query}` : pathname;
}

export function parseParticipantId(value: unknown): ParticipantId {
  return participantIdSchema.parse(value);
}

export function parseInvitationId(value: unknown): InvitationId {
  return invitationIdSchema.parse(value);
}

export function parseSessionId(value: unknown): SessionId {
  return sessionIdSchema.parse(value);
}

export function parseRecordId(value: unknown): RecordId {
  return recordIdSchema.parse(value);
}

export function parsePostingId(value: unknown): PostingId {
  return postingIdSchema.parse(value);
}

export function parseOperationKey(value: unknown): OperationKey {
  return operationKeySchema.parse(value);
}

export function parseAuthenticatedParticipant(value: unknown): AuthenticatedParticipant {
  return authenticatedParticipantSchema.parse(value);
}
