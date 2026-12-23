import { randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
  IDENTITY_ROUTE_PATHS,
  sanitizeReturnTarget,
  type AccountStatus,
  type AuthenticatedParticipant,
  type AuthErrorCode,
  type AuthProviderMode,
  type CreateInvitationInput,
  type InvitationId,
  type InvitationPreviewResponse,
  type OperatorAccountView,
  type OperatorInvitationView,
  type ParticipantId,
  type SessionId,
} from '@tapjob/shared';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../database/index.js';
import { timingSafeTokenEqual, validatePublicOrigin } from './cookies-and-csrf.js';
import {
  FakeGoogleIdentityProvider,
  type FakeGoogleAccountInput,
  type GoogleIdentityProvider,
  OidcGoogleIdentityProvider,
} from './google-identity-provider.js';
import { hashSecretToken, SqliteIdentityStore } from './identity-store.js';
import {
  type AccountDisabledInTxHook,
  type CreatedInvitationResult,
  type CreatedSessionResult,
  IdentityError,
  type IdentityModuleOptions,
  type IdentityPublicInterface,
  type InviteResumeHandle,
  type OperatorBootstrapConfig,
  type VerifiedWebSession,
} from './identity.types.js';

export const IDENTITY_MODULE_OPTIONS = Symbol('IDENTITY_MODULE_OPTIONS');

const REPLAY_TOKEN_TTL_MS = 2 * 60 * 1000; // 2 minutes ephemeral in-memory retry recovery only

export interface StartedOAuthFlow {
  readonly authorizationUrl: string;
  readonly txCookie: string;
  readonly txMaxAgeSeconds: number;
}

export interface PreviewInvitationWithResumeResult {
  readonly preview: InvitationPreviewResponse;
  readonly resumeHandle: InviteResumeHandle | null;
  readonly clearResumeCookie: boolean;
}

export type CompletedOAuthCallback =
  | {
      readonly ok: true;
      readonly sessionResult: CreatedSessionResult;
      readonly returnTo: string;
      readonly clearResumeCookie: boolean;
    }
  | {
      readonly ok: false;
      readonly errorCode: AuthErrorCode;
      readonly redirectPath: string;
      readonly resumeHandle: InviteResumeHandle | null;
      readonly clearResumeCookie: boolean;
    };

function hasNonEmptyEnv(value: string | undefined): boolean {
  return value !== undefined && value.trim().length > 0;
}

export function resolveIdentityOptionsFromEnv(
  explicit?: IdentityModuleOptions,
  env: NodeJS.ProcessEnv = process.env,
): IdentityModuleOptions {
  const envProviderRaw = env.TAPJOB_AUTH_PROVIDER?.trim().toLowerCase();
  const allowFake = env.TAPJOB_ALLOW_FAKE_AUTH?.trim().toLowerCase() === 'true';

  if (envProviderRaw !== undefined && envProviderRaw.length > 0 && envProviderRaw !== 'google' && envProviderRaw !== 'fake') {
    throw new Error(`Invalid TAPJOB_AUTH_PROVIDER value: "${envProviderRaw}" (expected "google" or "fake").`);
  }

  let providerMode: AuthProviderMode;
  if (explicit?.providerMode !== undefined) {
    providerMode = explicit.providerMode;
  } else if (envProviderRaw === 'fake') {
    if (!allowFake) {
      throw new Error(
        'TAPJOB_AUTH_PROVIDER=fake requires explicit opt-in via TAPJOB_ALLOW_FAKE_AUTH=true.',
      );
    }
    providerMode = 'fake';
  } else {
    // Always fail closed to 'google' unless fake mode is explicitly requested.
    providerMode = 'google';
  }

  const hasAnyRealGoogleEnv =
    hasNonEmptyEnv(env.TAPJOB_GOOGLE_CLIENT_ID) ||
    hasNonEmptyEnv(env.TAPJOB_GOOGLE_CLIENT_SECRET) ||
    hasNonEmptyEnv(env.TAPJOB_GOOGLE_ISSUER_URL);

  if (providerMode === 'fake' && (explicit?.googleOidc !== undefined || hasAnyRealGoogleEnv)) {
    throw new Error(
      'Cannot enable fake Google provider while any real Google OIDC credential or issuer field is configured.',
    );
  }

  let googleOidc = explicit?.googleOidc;
  if (googleOidc === undefined && providerMode === 'google') {
    const hasClientId = hasNonEmptyEnv(env.TAPJOB_GOOGLE_CLIENT_ID);
    const hasClientSecret = hasNonEmptyEnv(env.TAPJOB_GOOGLE_CLIENT_SECRET);
    if (hasClientId !== hasClientSecret) {
      throw new Error(
        'Both TAPJOB_GOOGLE_CLIENT_ID and TAPJOB_GOOGLE_CLIENT_SECRET must be set together.',
      );
    }
    if (hasClientId && hasClientSecret) {
      googleOidc = {
        clientId: env.TAPJOB_GOOGLE_CLIENT_ID?.trim() ?? '',
        clientSecret: env.TAPJOB_GOOGLE_CLIENT_SECRET?.trim() ?? '',
        ...(hasNonEmptyEnv(env.TAPJOB_GOOGLE_ISSUER_URL)
          ? { issuerUrl: env.TAPJOB_GOOGLE_ISSUER_URL?.trim() ?? '' }
          : {}),
      };
    }
  }

  const rawCookieSecure =
    explicit?.cookieSecure ??
    (hasNonEmptyEnv(env.TAPJOB_COOKIE_SECURE)
      ? env.TAPJOB_COOKIE_SECURE?.trim().toLowerCase() === 'true'
      : undefined);

  const rawPublicOrigin =
    explicit?.publicOrigin ??
    (hasNonEmptyEnv(env.TAPJOB_PUBLIC_ORIGIN) ? env.TAPJOB_PUBLIC_ORIGIN?.trim() : undefined);

  let validatedOrigin: string | undefined;
  let derivedCookieSecure = rawCookieSecure;

  if (providerMode === 'google' && googleOidc !== undefined && rawPublicOrigin === undefined) {
    throw new Error(
      'TAPJOB_PUBLIC_ORIGIN must be explicitly configured when Google OIDC credentials are enabled.',
    );
  }

  if (rawPublicOrigin !== undefined) {
    const checked = validatePublicOrigin(rawPublicOrigin, {
      providerMode,
      ...(rawCookieSecure !== undefined ? { cookieSecure: rawCookieSecure } : {}),
    });
    validatedOrigin = checked.origin;
    derivedCookieSecure = checked.secure;
  }

  let operatorBootstrap = explicit?.operatorBootstrap;
  if (operatorBootstrap === undefined && hasNonEmptyEnv(env.TAPJOB_OPERATOR_GOOGLE_SUB)) {
    const rawOpEmail = env.TAPJOB_OPERATOR_EMAIL?.trim();
    const rawOpName = env.TAPJOB_OPERATOR_NAME?.trim();
    operatorBootstrap = {
      googleSub: env.TAPJOB_OPERATOR_GOOGLE_SUB?.trim() ?? '',
      email:
        rawOpEmail !== undefined && rawOpEmail.length > 0 ? rawOpEmail : 'operator@tapjob.invalid',
      displayName:
        rawOpName !== undefined && rawOpName.length > 0 ? rawOpName : 'Tapjob Operator',
    };
  }

  return {
    providerMode,
    ...(googleOidc !== undefined ? { googleOidc } : {}),
    ...(operatorBootstrap !== undefined ? { operatorBootstrap } : {}),
    ...(validatedOrigin !== undefined ? { publicOrigin: validatedOrigin } : {}),
    ...(explicit?.sessionTtlSeconds !== undefined
      ? { sessionTtlSeconds: explicit.sessionTtlSeconds }
      : {}),
    ...(explicit?.oauthTxTtlSeconds !== undefined
      ? { oauthTxTtlSeconds: explicit.oauthTxTtlSeconds }
      : {}),
    ...(derivedCookieSecure !== undefined ? { cookieSecure: derivedCookieSecure } : {}),
  };
}

function mapIdentityErrorToAuthCode(error: unknown): AuthErrorCode {
  if (!(error instanceof IdentityError)) {
    return 'invalid_callback';
  }
  switch (error.code) {
    case 'NO_ACCOUNT':
      return 'no_account';
    case 'ACCOUNT_DISABLED':
      return 'account_disabled';
    case 'INVITATION_INVALID':
      return 'invite_invalid';
    case 'INVITATION_USED':
      return 'invite_used';
    case 'INVITATION_REVOKED':
      return 'invite_revoked';
    case 'INVITATION_EXPIRED':
      return 'invite_expired';
    case 'ALREADY_REGISTERED':
      return 'already_registered';
    case 'PROVIDER_ERROR':
      return 'provider_unavailable';
    default:
      return 'invalid_callback';
  }
}

function buildSignInRedirect(errorCode: AuthErrorCode, returnTo?: string): string {
  const params = new URLSearchParams({ authError: errorCode });
  const safeReturn = sanitizeReturnTarget(returnTo, '/');
  if (safeReturn !== '/') {
    params.set('returnTo', safeReturn);
  }
  return `${IDENTITY_ROUTE_PATHS.signIn}?${params.toString()}`;
}

@Injectable()
export class IdentityService implements IdentityPublicInterface, OnModuleInit {
  private readonly store: SqliteIdentityStore;
  private readonly provider: GoogleIdentityProvider | null;
  private readonly fakeProvider: FakeGoogleIdentityProvider | null;
  private readonly resolvedOptions: IdentityModuleOptions;
  private readonly ephemeralReplayTokens = new Map<
    string,
    { readonly rawToken: string; readonly expiresAtMs: number }
  >();
  public readonly sessionTtlSeconds: number;
  public readonly oauthTxTtlSeconds: number;

  public constructor(
    @Inject(DATABASE_CONNECTION)
    connection: DatabaseConnection,
    @Inject(IDENTITY_MODULE_OPTIONS)
    options?: IdentityModuleOptions,
  ) {
    this.resolvedOptions = resolveIdentityOptionsFromEnv(options);
    this.sessionTtlSeconds = this.resolvedOptions.sessionTtlSeconds ?? 60 * 60 * 24 * 7;
    this.oauthTxTtlSeconds = this.resolvedOptions.oauthTxTtlSeconds ?? 60 * 10;
    this.store = new SqliteIdentityStore(connection.db, {
      providerMode: this.providerMode,
      sessionTtlSeconds: this.sessionTtlSeconds,
      oauthTxTtlSeconds: this.oauthTxTtlSeconds,
    });

    if (this.resolvedOptions.providerMode === 'fake') {
      this.fakeProvider = new FakeGoogleIdentityProvider();
      this.provider = this.fakeProvider;
    } else if (this.resolvedOptions.googleOidc !== undefined) {
      this.fakeProvider = null;
      this.provider = new OidcGoogleIdentityProvider(this.resolvedOptions.googleOidc);
    } else {
      this.fakeProvider = null;
      this.provider = null;
    }
  }

  public onModuleInit(): void {
    // Symmetrically fail closed before any bootstrap writes if the database contains
    // accounts/sessions/invitations created under the other auth provider mode.
    if (this.store.hasForeignProviderRecords()) {
      throw new Error(
        `Refusing to start in ${this.providerMode} auth mode against a database containing accounts or sessions from another auth provider.`,
      );
    }
    if (this.resolvedOptions.operatorBootstrap !== undefined) {
      this.store.bootstrapOperator(this.resolvedOptions.operatorBootstrap);
    }
  }

  public get providerMode(): AuthProviderMode {
    return this.resolvedOptions.providerMode ?? 'google';
  }

  public get forceSecureCookies(): boolean | undefined {
    return this.resolvedOptions.cookieSecure;
  }

  public get publicOrigin(): string | undefined {
    return this.resolvedOptions.publicOrigin;
  }

  public getFakeProvider(): FakeGoogleIdentityProvider | null {
    return this.fakeProvider;
  }

  public bootstrapOperator(config: OperatorBootstrapConfig): AuthenticatedParticipant {
    return this.store.bootstrapOperator(config);
  }

  public previewInvitation(rawToken: string): InvitationPreviewResponse {
    return this.store.previewInvitation(rawToken);
  }

  public previewInvitationWithResume(input: {
    readonly rawToken?: string;
    readonly existingResumeHandle?: string;
    readonly returnTo?: string;
  }): PreviewInvitationWithResumeResult {
    const trimmedToken = input.rawToken?.trim();
    if (trimmedToken !== undefined && trimmedToken.length > 0) {
      const tokenHash = hashSecretToken(trimmedToken);
      const safeReturnTo = sanitizeReturnTarget(input.returnTo, '/');
      const preview = this.store.previewInvitationByTokenHash(tokenHash, safeReturnTo);
      if (preview.status === 'valid') {
        const resumeHandle = this.store.upsertInviteResume({
          tokenHash,
          returnTo: safeReturnTo,
          ...(input.existingResumeHandle !== undefined
            ? { existingHandle: input.existingResumeHandle }
            : {}),
        });
        return { preview, resumeHandle, clearResumeCookie: false };
      }
      this.store.deleteInviteResume(input.existingResumeHandle);
      return { preview, resumeHandle: null, clearResumeCookie: true };
    }

    if (input.existingResumeHandle !== undefined && input.existingResumeHandle.trim().length > 0) {
      const resolved = this.store.resolveInviteResume(input.existingResumeHandle);
      if (resolved !== null) {
        const preview = this.store.previewInvitationByTokenHash(
          resolved.invitationTokenHash,
          resolved.returnTo,
        );
        if (preview.status === 'valid') {
          return { preview, resumeHandle: null, clearResumeCookie: false };
        }
      }
      this.store.deleteInviteResume(input.existingResumeHandle);
      return {
        preview: { status: 'invalid', inviterDisplayName: null, expiresAt: null },
        resumeHandle: null,
        clearResumeCookie: true,
      };
    }

    return {
      preview: { status: 'invalid', inviterDisplayName: null, expiresAt: null },
      resumeHandle: null,
      clearResumeCookie: false,
    };
  }

  public async startGoogleSignIn(input: {
    readonly origin: string;
    readonly returnTo?: string;
    readonly rawInviteToken?: string;
    readonly useInviteResume?: boolean;
    readonly existingResumeHandle?: string;
  }): Promise<StartedOAuthFlow> {
    if (this.provider === null) {
      throw new IdentityError(
        'PROVIDER_ERROR',
        'Google sign-in is not configured on this server.',
      );
    }

    let flow: 'signin' | 'redeem' = 'signin';
    let invitationTokenHash: string | undefined;
    let effectiveReturnTo = input.returnTo;

    const trimmedToken = input.rawInviteToken?.trim();
    if (trimmedToken !== undefined && trimmedToken.length > 0) {
      flow = 'redeem';
      invitationTokenHash = hashSecretToken(trimmedToken);
    } else if (input.useInviteResume === true) {
      flow = 'redeem';
      const resolved =
        input.existingResumeHandle !== undefined
          ? this.store.resolveInviteResume(input.existingResumeHandle)
          : null;
      if (resolved === null) {
        throw new IdentityError(
          'INVITATION_INVALID',
          'Your invitation session expired. Open your invitation link again to continue.',
        );
      }
      invitationTokenHash = resolved.invitationTokenHash;
      effectiveReturnTo = input.returnTo ?? resolved.returnTo;
    }

    if (flow === 'redeem' && invitationTokenHash !== undefined) {
      const preview = this.store.previewInvitationByTokenHash(invitationTokenHash);
      if (preview.status !== 'valid') {
        const codeMap = {
          used: 'INVITATION_USED',
          revoked: 'INVITATION_REVOKED',
          expired: 'INVITATION_EXPIRED',
          invalid: 'INVITATION_INVALID',
        } as const;
        throw new IdentityError(
          codeMap[preview.status],
          'This invitation link is no longer valid.',
        );
      }
    }

    const state = randomBytes(32).toString('base64url');
    const nonce = randomBytes(32).toString('base64url');
    const txCookie = randomBytes(32).toString('base64url');
    const pkce = await this.provider.createPkcePair();
    const redirectUri = `${input.origin}/api/auth/google/callback`;

    const authorizationUrl = await this.provider.buildAuthorizationUrl({
      state,
      nonce,
      codeChallenge: pkce.codeChallenge,
      redirectUri,
    });

    this.store.createOAuthTransaction({
      state,
      txCookie,
      nonce,
      codeVerifier: pkce.codeVerifier,
      flow,
      ...(invitationTokenHash !== undefined ? { invitationTokenHash } : {}),
      ...(effectiveReturnTo !== undefined ? { returnTo: effectiveReturnTo } : {}),
    });

    return {
      authorizationUrl,
      txCookie,
      txMaxAgeSeconds: this.oauthTxTtlSeconds,
    };
  }

  public async completeGoogleCallback(input: {
    readonly origin: string;
    readonly rawPathAndQuery: string;
    readonly txCookie: string | undefined;
    readonly existingResumeHandle?: string;
    readonly priorSessionToken?: string;
  }): Promise<CompletedOAuthCallback> {
    if (this.provider === null) {
      return {
        ok: false,
        errorCode: 'provider_unavailable',
        redirectPath: buildSignInRedirect('provider_unavailable'),
        resumeHandle: null,
        clearResumeCookie: false,
      };
    }

    const callbackUrl = new URL(input.rawPathAndQuery, input.origin);
    const state = callbackUrl.searchParams.get('state')?.trim();
    const oauthError = callbackUrl.searchParams.get('error')?.trim();

    if (
      state === undefined ||
      state.length === 0 ||
      input.txCookie === undefined ||
      input.txCookie.length === 0
    ) {
      return {
        ok: false,
        errorCode: 'invalid_callback',
        redirectPath: buildSignInRedirect('invalid_callback'),
        resumeHandle: null,
        clearResumeCookie: false,
      };
    }

    let tx;
    try {
      tx = this.store.consumeOAuthTransaction({
        state,
        txCookie: input.txCookie,
      });
    } catch {
      return {
        ok: false,
        errorCode: 'invalid_callback',
        redirectPath: buildSignInRedirect('invalid_callback'),
        resumeHandle: null,
        clearResumeCookie: false,
      };
    }

    const safeReturnTo = sanitizeReturnTarget(tx.returnTo, '/');

    const buildFailure = (errorCode: AuthErrorCode): CompletedOAuthCallback => {
      const retryableOnInvite =
        tx.flow === 'redeem' &&
        tx.invitationTokenHash !== null &&
        (errorCode === 'cancelled' || errorCode === 'provider_unavailable');

      if (retryableOnInvite && tx.invitationTokenHash !== null) {
        const preview = this.store.previewInvitationByTokenHash(tx.invitationTokenHash);
        if (preview.status === 'valid') {
          const resumeHandle = this.store.upsertInviteResume({
            tokenHash: tx.invitationTokenHash,
            returnTo: safeReturnTo,
            ...(input.existingResumeHandle !== undefined
              ? { existingHandle: input.existingResumeHandle }
              : {}),
          });
          return {
            ok: false,
            errorCode,
            redirectPath: `${IDENTITY_ROUTE_PATHS.invite}?authError=${encodeURIComponent(errorCode)}`,
            resumeHandle,
            clearResumeCookie: false,
          };
        }
      }

      if (tx.flow === 'redeem') {
        this.store.deleteInviteResume(input.existingResumeHandle);
      }

      return {
        ok: false,
        errorCode,
        redirectPath: buildSignInRedirect(errorCode, safeReturnTo),
        resumeHandle: null,
        clearResumeCookie: tx.flow === 'redeem',
      };
    };

    if (oauthError !== undefined && oauthError.length > 0) {
      if (oauthError === 'access_denied') {
        return buildFailure('cancelled');
      }
      if (oauthError === 'temporarily_unavailable' || oauthError === 'server_error') {
        return buildFailure('provider_unavailable');
      }
      return buildFailure('invalid_callback');
    }

    try {
      const redirectUri = `${input.origin}/api/auth/google/callback`;
      const identity = await this.provider.exchangeCallback({
        callbackUrl,
        expectedState: state,
        expectedNonce: tx.nonce,
        codeVerifier: tx.codeVerifier,
        redirectUri,
      });

      const sessionResult =
        tx.flow === 'redeem'
          ? this.store.redeemInvitationAtomically({
              ...(tx.invitationTokenHash !== null ? { tokenHash: tx.invitationTokenHash } : {}),
              googleSub: identity.sub,
              email: identity.email,
              displayName: identity.displayName,
            })
          : this.store.signInReturningAccount({
              googleSub: identity.sub,
              email: identity.email,
              displayName: identity.displayName,
            });

      // Revoke any prior browser session on successful sign-in/redemption.
      this.store.revokeSessionByRawToken(input.priorSessionToken);
      if (tx.flow === 'redeem') {
        this.store.deleteInviteResume(input.existingResumeHandle);
      }

      return {
        ok: true,
        sessionResult,
        returnTo: safeReturnTo,
        clearResumeCookie: tx.flow === 'redeem',
      };
    } catch (error) {
      return buildFailure(mapIdentityErrorToAuthCode(error));
    }
  }

  public completeFakeGoogleAction(input: {
    readonly state: string;
    readonly action: 'approve' | 'cancel';
    readonly account?: FakeGoogleAccountInput;
  }): string {
    if (this.fakeProvider === null) {
      throw new IdentityError('NOT_FOUND', 'Fake Google sign-in is not enabled.');
    }
    return this.fakeProvider.completeFakeAuthorization(input);
  }

  public verifyWebSession(rawToken: string): VerifiedWebSession | null {
    return this.store.verifyWebSession(rawToken);
  }

  public verifyCsrfToken(session: VerifiedWebSession, headerValue: string | undefined): boolean {
    return timingSafeTokenEqual(session.csrfToken, headerValue);
  }

  public getActiveAccountByParticipantId(
    participantId: ParticipantId,
  ): AuthenticatedParticipant | null {
    return this.store.getActiveAccountByParticipantId(participantId);
  }

  public getActiveAccountContactByParticipantId(
    participantId: ParticipantId,
  ): { readonly email: string; readonly displayName: string } | null {
    return this.store.getActiveAccountContactByParticipantId(participantId);
  }

  public registerAccountDisabledHook(hook: AccountDisabledInTxHook): () => void {
    return this.store.registerAccountDisabledHook(hook);
  }

  public revokeSession(sessionId: SessionId): void {
    this.store.revokeSession(sessionId);
  }

  public revokeAllSessionsForParticipant(participantId: ParticipantId): void {
    this.store.revokeAllSessionsForParticipant(participantId);
  }

  public createInvitation(
    actor: AuthenticatedParticipant,
    input: CreateInvitationInput,
  ): CreatedInvitationResult {
    this.pruneReplayTokens();
    const created = this.store.createInvitation(actor, input);
    const cacheKey =
      input.operationKey !== undefined ? `${actor.participantId}:${input.operationKey}` : null;

    if (!created.replayed && created.rawToken !== null && cacheKey !== null) {
      this.ephemeralReplayTokens.set(cacheKey, {
        rawToken: created.rawToken,
        expiresAtMs: Date.now() + REPLAY_TOKEN_TTL_MS,
      });
      return created;
    }

    if (created.replayed && cacheKey !== null) {
      const cached = this.ephemeralReplayTokens.get(cacheKey);
      if (cached !== undefined && cached.expiresAtMs > Date.now()) {
        return {
          invitation: created.invitation,
          rawToken: cached.rawToken,
          replayed: true,
        };
      }
    }

    return created;
  }

  public revokeInvitation(
    actor: AuthenticatedParticipant,
    invitationId: InvitationId,
  ): OperatorInvitationView {
    return this.store.revokeInvitation(actor, invitationId);
  }

  public listInvitations(actor: AuthenticatedParticipant): OperatorInvitationView[] {
    return this.store.listInvitations(actor);
  }

  public listAccounts(actor: AuthenticatedParticipant): OperatorAccountView[] {
    return this.store.listAccounts(actor);
  }

  public setAccountStatus(
    actor: AuthenticatedParticipant,
    participantId: ParticipantId,
    status: AccountStatus,
  ): OperatorAccountView {
    return this.store.setAccountStatus(actor, participantId, status);
  }

  private pruneReplayTokens(): void {
    const now = Date.now();
    for (const [key, value] of this.ephemeralReplayTokens.entries()) {
      if (value.expiresAtMs <= now) {
        this.ephemeralReplayTokens.delete(key);
      }
    }
  }
}
