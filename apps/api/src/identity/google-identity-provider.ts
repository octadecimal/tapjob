import { createHash, randomBytes } from 'node:crypto';
import {
  assertIdentityOnlyScopes,
  GOOGLE_IDENTITY_ONLY_SCOPES,
  type AuthProviderMode,
} from '@tapjob/shared';
import * as oidc from 'openid-client';
import { z } from 'zod';
import { type GoogleOidcConfig, IdentityError } from './identity.types.js';

export const GOOGLE_OIDC_ISSUER = 'https://accounts.google.com';

export interface PkcePair {
  readonly codeVerifier: string;
  readonly codeChallenge: string;
}

export interface VerifiedGoogleIdentity {
  readonly sub: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly grantedScopes: readonly string[];
}

export interface GoogleAuthorizationRequest {
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
}

export interface GoogleCallbackExchangeInput {
  readonly callbackUrl: URL;
  readonly expectedState: string;
  readonly expectedNonce: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
}

export interface GoogleIdentityProvider {
  readonly mode: AuthProviderMode;
  createPkcePair(): Promise<PkcePair>;
  buildAuthorizationUrl(input: GoogleAuthorizationRequest): Promise<string>;
  exchangeCallback(input: GoogleCallbackExchangeInput): Promise<VerifiedGoogleIdentity>;
}

const idTokenClaimsSchema = z.object({
  sub: z.string().trim().min(1).max(255),
  email: z.email().max(320),
  email_verified: z.boolean().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  given_name: z.string().trim().min(1).max(160).optional(),
});

function isProviderOutageError(error: unknown): boolean {
  if (error instanceof IdentityError) {
    return error.code === 'PROVIDER_ERROR';
  }
  if (error instanceof oidc.ResponseBodyError) {
    return error.status >= 500 || error.error === 'temporarily_unavailable' || error.error === 'server_error';
  }
  if (error instanceof TypeError) {
    // Undici / Fetch transport failures (DNS, ECONNREFUSED, socket reset, timeout)
    return true;
  }
  if (error instanceof Error) {
    const code = (error as { code?: unknown }).code;
    if (
      code === 'OAUTH_RESPONSE_IS_NOT_CONFORM' ||
      code === 'ECONNREFUSED' ||
      code === 'ECONNRESET' ||
      code === 'ETIMEDOUT' ||
      code === 'UND_ERR_CONNECT_TIMEOUT' ||
      code === 'ABORT_ERR'
    ) {
      return true;
    }
    if (error.name === 'AbortError' || error.name === 'TimeoutError') {
      return true;
    }
    // Check nested cause for network errors
    const cause = (error as { cause?: unknown }).cause;
    if (cause !== undefined && cause !== error) {
      return isProviderOutageError(cause);
    }
  }
  return false;
}

export class OidcGoogleIdentityProvider implements GoogleIdentityProvider {
  public readonly mode = 'google' as const;
  private configPromise: Promise<oidc.Configuration> | undefined;

  public constructor(private readonly config: GoogleOidcConfig) {}

  public async createPkcePair(): Promise<PkcePair> {
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    return { codeVerifier, codeChallenge };
  }

  public async buildAuthorizationUrl(input: GoogleAuthorizationRequest): Promise<string> {
    const clientConfig = await this.getClientConfiguration();
    const requestedScopes = [...GOOGLE_IDENTITY_ONLY_SCOPES];
    assertIdentityOnlyScopes(requestedScopes, { allowGoogleAliases: false });

    const url = oidc.buildAuthorizationUrl(clientConfig, {
      redirect_uri: input.redirectUri,
      scope: requestedScopes.join(' '),
      state: input.state,
      nonce: input.nonce,
      code_challenge: input.codeChallenge,
      code_challenge_method: 'S256',
      prompt: 'select_account',
    });
    return url.toString();
  }

  public async exchangeCallback(
    input: GoogleCallbackExchangeInput,
  ): Promise<VerifiedGoogleIdentity> {
    const clientConfig = await this.getClientConfiguration();

    let tokens;
    try {
      tokens = await oidc.authorizationCodeGrant(clientConfig, input.callbackUrl, {
        pkceCodeVerifier: input.codeVerifier,
        expectedState: input.expectedState,
        expectedNonce: input.expectedNonce,
        idTokenExpected: true,
      });
    } catch (error) {
      if (isProviderOutageError(error)) {
        throw new IdentityError(
          'PROVIDER_ERROR',
          'Google sign-in is temporarily unavailable. Please try again.',
        );
      }
      throw new IdentityError(
        'INVALID_CALLBACK',
        error instanceof Error ? error.message : 'Google sign-in verification failed.',
      );
    }

    const rawScope =
      typeof tokens.scope === 'string' ? tokens.scope : GOOGLE_IDENTITY_ONLY_SCOPES.join(' ');
    const grantedScopes = rawScope
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    try {
      assertIdentityOnlyScopes(grantedScopes, { allowGoogleAliases: true });
    } catch (error) {
      throw new IdentityError(
        'INVALID_CALLBACK',
        error instanceof Error ? error.message : 'Google returned unauthorized scopes.',
      );
    }

    const claims = tokens.claims();
    if (claims === undefined) {
      throw new IdentityError('INVALID_CALLBACK', 'Google sign-in did not return an ID token.');
    }

    const parsedClaims = idTokenClaimsSchema.parse(claims);
    if (parsedClaims.email_verified !== true) {
      throw new IdentityError(
        'INVALID_CALLBACK',
        'Google sign-in requires a verified email address.',
      );
    }

    const displayName = parsedClaims.name ?? parsedClaims.given_name ?? parsedClaims.email;
    return {
      sub: parsedClaims.sub,
      email: parsedClaims.email,
      emailVerified: true,
      displayName,
      grantedScopes,
    };
  }

  private async getClientConfiguration(): Promise<oidc.Configuration> {
    if (this.configPromise === undefined) {
      const issuer = new URL(this.config.issuerUrl ?? GOOGLE_OIDC_ISSUER);
      const discoveryOptions =
        this.config.customFetch !== undefined
          ? { [oidc.customFetch]: this.config.customFetch }
          : undefined;
      const attempt = oidc
        .discovery(
          issuer,
          this.config.clientId,
          undefined,
          oidc.ClientSecretPost(this.config.clientSecret),
          discoveryOptions,
        )
        .then((configuration) => {
          if (this.config.customFetch !== undefined) {
            configuration[oidc.customFetch] = this.config.customFetch;
          }
          return configuration;
        })
        .catch((error: unknown) => {
          // Never cache a failed discovery attempt so transient outages recover cleanly.
          if (this.configPromise === attempt) {
            this.configPromise = undefined;
          }
          throw new IdentityError(
            'PROVIDER_ERROR',
            error instanceof Error
              ? `Google sign-in discovery failed: ${error.message}`
              : 'Google sign-in discovery is temporarily unavailable.',
          );
        });
      this.configPromise = attempt;
    }
    return this.configPromise;
  }
}

interface PendingFakeAuthorization {
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly redirectUri: string;
  readonly expiresAtMs: number;
}

interface IssuedFakeCode {
  readonly state: string;
  readonly nonce: string;
  readonly codeChallenge: string;
  readonly identity: VerifiedGoogleIdentity;
  readonly expiresAtMs: number;
}

export interface FakeGoogleAccountInput {
  readonly googleSub: string;
  readonly email: string;
  readonly displayName: string;
}

/**
 * Local-only fake Google identity provider for automated tests and synthetic
 * previews. Never performs external network requests or accepts real credentials.
 */
export class FakeGoogleIdentityProvider implements GoogleIdentityProvider {
  public readonly mode = 'fake' as const;
  private readonly pendingAuths = new Map<string, PendingFakeAuthorization>();
  private readonly issuedCodes = new Map<string, IssuedFakeCode>();

  public async createPkcePair(): Promise<PkcePair> {
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    return { codeVerifier, codeChallenge };
  }

  public buildAuthorizationUrl(input: GoogleAuthorizationRequest): Promise<string> {
    this.pruneExpired();
    this.pendingAuths.set(input.state, {
      state: input.state,
      nonce: input.nonce,
      codeChallenge: input.codeChallenge,
      redirectUri: input.redirectUri,
      expiresAtMs: Date.now() + 10 * 60 * 1000,
    });
    const params = new URLSearchParams({
      state: input.state,
      scope: GOOGLE_IDENTITY_ONLY_SCOPES.join(' '),
    });
    return Promise.resolve(`/api/auth/fake-google/authorize?${params.toString()}`);
  }

  public hasPendingState(state: string): boolean {
    this.pruneExpired();
    return this.pendingAuths.has(state);
  }

  public completeFakeAuthorization(input: {
    readonly state: string;
    readonly action: 'approve' | 'cancel';
    readonly account?: FakeGoogleAccountInput;
  }): string {
    this.pruneExpired();
    const pending = this.pendingAuths.get(input.state);
    if (pending === undefined) {
      throw new IdentityError('INVALID_CALLBACK', 'Fake sign-in state was not found or expired.');
    }
    this.pendingAuths.delete(input.state);

    const callbackUrl = new URL(pending.redirectUri);
    callbackUrl.searchParams.set('state', pending.state);

    if (input.action === 'cancel') {
      callbackUrl.searchParams.set('error', 'access_denied');
      return `${callbackUrl.pathname}${callbackUrl.search}`;
    }

    if (input.account === undefined) {
      throw new IdentityError('VALIDATION_ERROR', 'Fake Google account details are required.');
    }

    const code = `fake_code_${randomBytes(16).toString('base64url')}`;
    const identity: VerifiedGoogleIdentity = {
      sub: input.account.googleSub.trim(),
      email: z.email().max(320).parse(input.account.email.trim()),
      emailVerified: true,
      displayName: z.string().trim().min(1).max(160).parse(input.account.displayName.trim()),
      grantedScopes: [...GOOGLE_IDENTITY_ONLY_SCOPES],
    };

    this.issuedCodes.set(code, {
      state: pending.state,
      nonce: pending.nonce,
      codeChallenge: pending.codeChallenge,
      identity,
      expiresAtMs: Date.now() + 2 * 60 * 1000,
    });

    callbackUrl.searchParams.set('code', code);
    return `${callbackUrl.pathname}${callbackUrl.search}`;
  }

  public exchangeCallback(input: GoogleCallbackExchangeInput): Promise<VerifiedGoogleIdentity> {
    this.pruneExpired();
    const code = input.callbackUrl.searchParams.get('code');
    const state = input.callbackUrl.searchParams.get('state');
    if (code === null || state === null || state !== input.expectedState) {
      throw new IdentityError('INVALID_CALLBACK', 'Callback parameters are invalid.');
    }

    const record = this.issuedCodes.get(code);
    if (record === undefined) {
      throw new IdentityError('INVALID_CALLBACK', 'Authorization code is invalid or already used.');
    }
    this.issuedCodes.delete(code);

    const expectedChallenge = createHash('sha256').update(input.codeVerifier).digest('base64url');
    if (
      record.state !== input.expectedState ||
      record.nonce !== input.expectedNonce ||
      record.codeChallenge !== expectedChallenge
    ) {
      throw new IdentityError('INVALID_CALLBACK', 'PKCE or nonce verification failed.');
    }

    assertIdentityOnlyScopes(record.identity.grantedScopes, { allowGoogleAliases: true });
    return Promise.resolve(record.identity);
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [key, item] of this.pendingAuths.entries()) {
      if (item.expiresAtMs <= now) {
        this.pendingAuths.delete(key);
      }
    }
    for (const [key, item] of this.issuedCodes.entries()) {
      if (item.expiresAtMs <= now) {
        this.issuedCodes.delete(key);
      }
    }
  }
}
