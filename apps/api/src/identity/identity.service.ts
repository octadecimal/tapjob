import { randomBytes } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import {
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
import { timingSafeTokenEqual } from './cookies-and-csrf.js';
import {
  FakeGoogleIdentityProvider,
  type FakeGoogleAccountInput,
  type GoogleIdentityProvider,
  OidcGoogleIdentityProvider,
} from './google-identity-provider.js';
import { SqliteIdentityStore } from './identity-store.js';
import {
  type CreatedInvitationResult,
  type CreatedSessionResult,
  IdentityError,
  type IdentityModuleOptions,
  type IdentityPublicInterface,
  type OperatorBootstrapConfig,
  type VerifiedWebSession,
} from './identity.types.js';

export const IDENTITY_MODULE_OPTIONS = Symbol('IDENTITY_MODULE_OPTIONS');

export interface StartedOAuthFlow {
  readonly authorizationUrl: string;
  readonly txCookie: string;
  readonly txMaxAgeSeconds: number;
}

export type CompletedOAuthCallback =
  | {
      readonly ok: true;
      readonly sessionResult: CreatedSessionResult;
      readonly returnTo: string;
    }
  | {
      readonly ok: false;
      readonly errorCode: AuthErrorCode;
    };

export function resolveIdentityOptionsFromEnv(
  explicit?: IdentityModuleOptions,
  env: NodeJS.ProcessEnv = process.env,
): IdentityModuleOptions {
  const isTestEnv = env.NODE_ENV === 'test' || env.VITEST === 'true';
  const envProviderRaw = env.TAPJOB_AUTH_PROVIDER?.trim().toLowerCase();
  const allowFakeInNonTest = env.TAPJOB_ALLOW_FAKE_AUTH === 'true';

  let providerMode: AuthProviderMode;
  if (explicit?.providerMode !== undefined) {
    providerMode = explicit.providerMode;
  } else if (envProviderRaw === 'fake') {
    if (!isTestEnv && !allowFakeInNonTest) {
      throw new Error(
        'TAPJOB_AUTH_PROVIDER=fake outside automated tests requires explicit TAPJOB_ALLOW_FAKE_AUTH=true.',
      );
    }
    providerMode = 'fake';
  } else if (envProviderRaw === 'google') {
    providerMode = 'google';
  } else if (env.TAPJOB_GOOGLE_CLIENT_ID !== undefined && env.TAPJOB_GOOGLE_CLIENT_ID.trim().length > 0) {
    providerMode = 'google';
  } else if (isTestEnv) {
    providerMode = 'fake';
  } else {
    providerMode = 'google';
  }

  let googleOidc = explicit?.googleOidc;
  if (
    googleOidc === undefined &&
    env.TAPJOB_GOOGLE_CLIENT_ID !== undefined &&
    env.TAPJOB_GOOGLE_CLIENT_ID.trim().length > 0 &&
    env.TAPJOB_GOOGLE_CLIENT_SECRET !== undefined &&
    env.TAPJOB_GOOGLE_CLIENT_SECRET.trim().length > 0
  ) {
    googleOidc = {
      clientId: env.TAPJOB_GOOGLE_CLIENT_ID.trim(),
      clientSecret: env.TAPJOB_GOOGLE_CLIENT_SECRET.trim(),
      ...(env.TAPJOB_GOOGLE_ISSUER_URL !== undefined && env.TAPJOB_GOOGLE_ISSUER_URL.trim().length > 0
        ? { issuerUrl: env.TAPJOB_GOOGLE_ISSUER_URL.trim() }
        : {}),
    };
  }

  if (providerMode === 'fake' && googleOidc !== undefined) {
    throw new Error('Cannot enable fake Google provider while real Google OIDC credentials are configured.');
  }

  let operatorBootstrap = explicit?.operatorBootstrap;
  if (
    operatorBootstrap === undefined &&
    env.TAPJOB_OPERATOR_GOOGLE_SUB !== undefined &&
    env.TAPJOB_OPERATOR_GOOGLE_SUB.trim().length > 0
  ) {
    const rawOpEmail = env.TAPJOB_OPERATOR_EMAIL?.trim();
    const rawOpName = env.TAPJOB_OPERATOR_NAME?.trim();
    operatorBootstrap = {
      googleSub: env.TAPJOB_OPERATOR_GOOGLE_SUB.trim(),
      email:
        rawOpEmail !== undefined && rawOpEmail.length > 0 ? rawOpEmail : 'operator@tapjob.invalid',
      displayName:
        rawOpName !== undefined && rawOpName.length > 0 ? rawOpName : 'Tapjob Operator',
    };
  }

  const cookieSecure =
    explicit?.cookieSecure ??
    (env.TAPJOB_COOKIE_SECURE !== undefined ? env.TAPJOB_COOKIE_SECURE === 'true' : undefined);

  const publicOrigin =
    explicit?.publicOrigin ??
    (env.TAPJOB_PUBLIC_ORIGIN !== undefined && env.TAPJOB_PUBLIC_ORIGIN.trim().length > 0
      ? new URL(env.TAPJOB_PUBLIC_ORIGIN.trim()).origin
      : undefined);

  return {
    providerMode,
    ...(googleOidc !== undefined ? { googleOidc } : {}),
    ...(operatorBootstrap !== undefined ? { operatorBootstrap } : {}),
    ...(publicOrigin !== undefined ? { publicOrigin } : {}),
    ...(explicit?.sessionTtlSeconds !== undefined
      ? { sessionTtlSeconds: explicit.sessionTtlSeconds }
      : {}),
    ...(explicit?.oauthTxTtlSeconds !== undefined
      ? { oauthTxTtlSeconds: explicit.oauthTxTtlSeconds }
      : {}),
    ...(cookieSecure !== undefined ? { cookieSecure } : {}),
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

@Injectable()
export class IdentityService implements IdentityPublicInterface, OnModuleInit {
  private readonly store: SqliteIdentityStore;
  private readonly provider: GoogleIdentityProvider | null;
  private readonly fakeProvider: FakeGoogleIdentityProvider | null;
  private readonly resolvedOptions: IdentityModuleOptions;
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

  public async startGoogleSignIn(input: {
    readonly origin: string;
    readonly returnTo?: string;
    readonly rawInviteToken?: string;
  }): Promise<StartedOAuthFlow> {
    if (this.provider === null) {
      throw new IdentityError(
        'PROVIDER_ERROR',
        'Google sign-in is not configured on this server.',
      );
    }

    const flow: 'signin' | 'redeem' =
      input.rawInviteToken !== undefined && input.rawInviteToken.trim().length > 0
        ? 'redeem'
        : 'signin';

    if (flow === 'redeem' && input.rawInviteToken !== undefined) {
      const preview = this.store.previewInvitation(input.rawInviteToken);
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

    this.store.createOAuthTransaction({
      state,
      txCookie,
      nonce,
      codeVerifier: pkce.codeVerifier,
      flow,
      ...(input.rawInviteToken !== undefined ? { rawInviteToken: input.rawInviteToken } : {}),
      ...(input.returnTo !== undefined ? { returnTo: input.returnTo } : {}),
    });

    const authorizationUrl = await this.provider.buildAuthorizationUrl({
      state,
      nonce,
      codeChallenge: pkce.codeChallenge,
      redirectUri,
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
  }): Promise<CompletedOAuthCallback> {
    if (this.provider === null) {
      return { ok: false, errorCode: 'provider_unavailable' };
    }

    const callbackUrl = new URL(input.rawPathAndQuery, input.origin);
    const state = callbackUrl.searchParams.get('state')?.trim();
    const oauthError = callbackUrl.searchParams.get('error')?.trim();

    if (state === undefined || state.length === 0 || input.txCookie === undefined || input.txCookie.length === 0) {
      return { ok: false, errorCode: 'invalid_callback' };
    }

    let tx;
    try {
      tx = this.store.consumeOAuthTransaction({
        state,
        txCookie: input.txCookie,
      });
    } catch {
      return { ok: false, errorCode: 'invalid_callback' };
    }

    if (oauthError !== undefined && oauthError.length > 0) {
      if (oauthError === 'access_denied') {
        return { ok: false, errorCode: 'cancelled' };
      }
      return { ok: false, errorCode: 'invalid_callback' };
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

      return {
        ok: true,
        sessionResult,
        returnTo: sanitizeReturnTarget(tx.returnTo, '/'),
      };
    } catch (error) {
      return {
        ok: false,
        errorCode: mapIdentityErrorToAuthCode(error),
      };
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
    return this.store.createInvitation(actor, input);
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
}
