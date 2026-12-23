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

export const IDENTITY_ROUTE_PATHS = {
  signIn: '/signin',
  invite: '/invite',
  admin: '/admin',
} as const;

export const GOOGLE_IDENTITY_ONLY_SCOPES = ['openid', 'email', 'profile'] as const;
export type GoogleIdentityOnlyScope = (typeof GOOGLE_IDENTITY_ONLY_SCOPES)[number];

export const GOOGLE_IDENTITY_SCOPE_ALIASES = [
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
] as const;
export type GoogleIdentityScopeAlias = (typeof GOOGLE_IDENTITY_SCOPE_ALIASES)[number];

const ALLOWED_REQUEST_SCOPE_SET = new Set<string>(GOOGLE_IDENTITY_ONLY_SCOPES);
const ALLOWED_RETURNED_SCOPE_SET = new Set<string>([
  ...GOOGLE_IDENTITY_ONLY_SCOPES,
  ...GOOGLE_IDENTITY_SCOPE_ALIASES,
]);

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
  'returnto',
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
    token: z.string().trim().min(1).max(256).optional(),
    returnTo: z.string().max(1024).optional(),
  })
  .strict();
export type InvitationPreviewInput = z.infer<typeof invitationPreviewInputSchema>;

export const invitationPreviewResponseSchema = z.object({
  status: invitationPreviewStatusSchema,
  inviterDisplayName: z.string().trim().min(1).max(160).nullable(),
  expiresAt: canonicalTimestampSchema.nullable(),
  returnTo: z.string().min(1).max(1024).optional(),
});
export type InvitationPreviewResponse = z.infer<typeof invitationPreviewResponseSchema>;

export const startGoogleSignInInputSchema = z
  .object({
    returnTo: z.string().max(1024).optional(),
    inviteToken: z.string().trim().min(1).max(256).optional(),
    useInviteResume: z.boolean().optional(),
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
    operationKey: operationKeySchema.optional(),
  })
  .strict();
export type CreateInvitationInput = z.infer<typeof createInvitationInputSchema>;

export const createInvitationResponseSchema = z.object({
  invitation: operatorInvitationViewSchema,
  invitePath: z.string().min(1).max(512).nullable(),
  replayed: z.boolean().optional(),
});
export type CreateInvitationResponse = z.infer<typeof createInvitationResponseSchema>;

export const updateAccountStatusInputSchema = z
  .object({
    status: accountStatusSchema,
  })
  .strict();
export type UpdateAccountStatusInput = z.infer<typeof updateAccountStatusInputSchema>;

export interface AssertIdentityOnlyScopesOptions {
  readonly allowGoogleAliases?: boolean;
}

export function assertIdentityOnlyScopes(
  scopes: readonly string[],
  options?: AssertIdentityOnlyScopesOptions,
): void {
  const allowedSet =
    options?.allowGoogleAliases === true ? ALLOWED_RETURNED_SCOPE_SET : ALLOWED_REQUEST_SCOPE_SET;
  const normalized = scopes.map((scope) => scope.trim()).filter((scope) => scope.length > 0);
  if (!normalized.includes('openid')) {
    throw new Error('Google sign-in must include the openid scope.');
  }
  for (const scope of normalized) {
    if (!allowedSet.has(scope)) {
      throw new Error(
        `Scope "${scope}" is forbidden; Tapjob Google sign-in is identity-only (openid, email, profile).`,
      );
    }
  }
}

const FORBIDDEN_RETURN_PATH_PREFIXES = ['/api', '/invite', '/signin', '/sign-in'] as const;

function normalizeValidatedInternalTarget(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }

  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 1024 ||
    !trimmed.startsWith('/') ||
    trimmed.startsWith('//') ||
    trimmed.includes('\\') ||
    /%5c/i.test(trimmed) ||
    /[\p{Cc}\p{Cf}]/u.test(trimmed)
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://tapjob.invalid');
  } catch {
    return null;
  }

  if (
    parsed.origin !== 'https://tapjob.invalid' ||
    parsed.username.length > 0 ||
    parsed.password.length > 0
  ) {
    return null;
  }

  const pathname = parsed.pathname;
  if (
    !pathname.startsWith('/') ||
    pathname.startsWith('//') ||
    pathname.includes('\\') ||
    /%5c/i.test(pathname) ||
    /[\p{Cc}\p{Cf}]/u.test(pathname)
  ) {
    return null;
  }

  const lowerPath = pathname.toLowerCase();
  for (const forbidden of FORBIDDEN_RETURN_PATH_PREFIXES) {
    if (lowerPath === forbidden || lowerPath.startsWith(`${forbidden}/`)) {
      return null;
    }
  }

  const cleanParams = new URLSearchParams();
  for (const [key, value] of parsed.searchParams.entries()) {
    if (!STRIPPED_RETURN_QUERY_PARAMS.has(key.toLowerCase())) {
      cleanParams.append(key, value);
    }
  }

  const query = cleanParams.toString();
  const candidate = query.length > 0 ? `${pathname}?${query}` : pathname;

  // Final post-normalization invariant: re-parse to guarantee same-origin internal path structure.
  if (!candidate.startsWith('/') || candidate.startsWith('//')) {
    return null;
  }
  let verified: URL;
  try {
    verified = new URL(candidate, 'https://tapjob.invalid');
  } catch {
    return null;
  }
  if (
    verified.origin !== 'https://tapjob.invalid' ||
    verified.pathname !== pathname ||
    !verified.pathname.startsWith('/') ||
    verified.pathname.startsWith('//') ||
    verified.hash.length > 0
  ) {
    return null;
  }

  return candidate;
}

export function sanitizeReturnTarget(raw: unknown, fallback = '/'): string {
  const safeFallback = normalizeValidatedInternalTarget(fallback) ?? '/';
  return normalizeValidatedInternalTarget(raw) ?? safeFallback;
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
