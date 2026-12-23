import type {
  AccountStatus,
  AuthenticatedParticipant,
  AuthProviderMode,
  CreateInvitationInput,
  InvitationId,
  InvitationPreviewResponse,
  OperatorAccountView,
  OperatorInvitationView,
  ParticipantId,
  SessionId,
} from '@tapjob/shared';
import type * as oidc from 'openid-client';

export type IdentityErrorCode =
  | 'VALIDATION_ERROR'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'INVITATION_INVALID'
  | 'INVITATION_USED'
  | 'INVITATION_REVOKED'
  | 'INVITATION_EXPIRED'
  | 'ALREADY_REGISTERED'
  | 'NO_ACCOUNT'
  | 'ACCOUNT_DISABLED'
  | 'INVALID_CALLBACK'
  | 'SELF_DISABLE_FORBIDDEN'
  | 'PROVIDER_ERROR';

export class IdentityError extends Error {
  public readonly code: IdentityErrorCode;

  public constructor(code: IdentityErrorCode, message: string) {
    super(message);
    this.name = 'IdentityError';
    this.code = code;
  }
}

export interface OperatorBootstrapConfig {
  readonly googleSub: string;
  readonly email: string;
  readonly displayName: string;
}

export interface GoogleOidcConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly issuerUrl?: string;
  readonly customFetch?: oidc.CustomFetch;
}

export interface IdentityModuleOptions {
  readonly providerMode?: AuthProviderMode;
  readonly googleOidc?: GoogleOidcConfig;
  readonly operatorBootstrap?: OperatorBootstrapConfig;
  readonly publicOrigin?: string;
  readonly sessionTtlSeconds?: number;
  readonly oauthTxTtlSeconds?: number;
  readonly cookieSecure?: boolean;
}

export interface VerifiedWebSession {
  readonly sessionId: SessionId;
  readonly participant: AuthenticatedParticipant;
  readonly email: string;
  readonly inviterDisplayName: string | null;
  readonly csrfToken: string;
  readonly expiresAt: string;
}

export interface CreatedSessionResult {
  readonly rawSessionToken: string;
  readonly session: VerifiedWebSession;
}

export interface CreatedInvitationResult {
  readonly invitation: OperatorInvitationView;
  readonly rawToken: string | null;
  readonly replayed: boolean;
}

export interface InviteResumeHandle {
  readonly rawHandle: string;
  readonly maxAgeSeconds: number;
  readonly returnTo: string;
}

export interface ResolvedInviteResume {
  readonly invitationTokenHash: string;
  readonly returnTo: string;
}

export interface StoredOAuthTransaction {
  readonly stateHash: string;
  readonly txCookieHash: string;
  readonly nonce: string;
  readonly codeVerifier: string;
  readonly flow: 'signin' | 'redeem';
  readonly invitationTokenHash: string | null;
  readonly returnTo: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export type AccountDisabledInTxHook = (
  participantId: ParticipantId,
  disabledAtIso: string,
) => void;

export interface IdentityPublicInterface {
  verifyWebSession(rawToken: string): VerifiedWebSession | null;
  getActiveAccountByParticipantId(participantId: ParticipantId): AuthenticatedParticipant | null;
  registerAccountDisabledHook(hook: AccountDisabledInTxHook): () => void;
  revokeSession(sessionId: SessionId): void;
  revokeAllSessionsForParticipant(participantId: ParticipantId): void;
  bootstrapOperator(config: OperatorBootstrapConfig): AuthenticatedParticipant;
  previewInvitation(rawToken: string): InvitationPreviewResponse;
  createInvitation(
    actor: AuthenticatedParticipant,
    input: CreateInvitationInput,
  ): CreatedInvitationResult;
  revokeInvitation(
    actor: AuthenticatedParticipant,
    invitationId: InvitationId,
  ): OperatorInvitationView;
  listInvitations(actor: AuthenticatedParticipant): OperatorInvitationView[];
  listAccounts(actor: AuthenticatedParticipant): OperatorAccountView[];
  setAccountStatus(
    actor: AuthenticatedParticipant,
    participantId: ParticipantId,
    status: AccountStatus,
  ): OperatorAccountView;
}
