import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type * as oidc from 'openid-client';
import { describe, expect, it } from 'vitest';
import { IdentityError, OidcGoogleIdentityProvider } from '../src/identity/index.js';

interface MockTokenBehavior {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  nonceOverride?: string;
  scopeResponse?: string;
  audienceOverride?: string;
  issuerOverride?: string;
  expired?: boolean;
  tokenEndpoint503?: boolean;
  discoveryFailuresRemaining?: number;
}

describe('OidcGoogleIdentityProvider (established openid-client integration)', () => {
  async function createMockOidcFetch(behaviorRef: { current: MockTokenBehavior }) {
    const issuer = 'https://oidc.tapjob.invalid';
    const { publicKey, privateKey } = await generateKeyPair('RS256');
    const publicJwk = await exportJWK(publicKey);
    publicJwk.kid = 'test-key-1';
    publicJwk.use = 'sig';
    publicJwk.alg = 'RS256';

    const issuedCodes = new Map<string, { nonce: string; codeChallenge: string }>();

    const customFetch: oidc.CustomFetch = async (input, init) => {
      const url = new URL(input);

      if (url.pathname === '/.well-known/openid-configuration') {
        if ((behaviorRef.current.discoveryFailuresRemaining ?? 0) > 0) {
          behaviorRef.current.discoveryFailuresRemaining =
            (behaviorRef.current.discoveryFailuresRemaining ?? 1) - 1;
          return new Response('Service Unavailable', { status: 503 });
        }
        return new Response(
          JSON.stringify({
            issuer,
            authorization_endpoint: `${issuer}/authorize`,
            token_endpoint: `${issuer}/token`,
            jwks_uri: `${issuer}/jwks`,
            response_types_supported: ['code'],
            subject_types_supported: ['public'],
            id_token_signing_alg_values_supported: ['RS256'],
            code_challenge_methods_supported: ['S256'],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url.pathname === '/jwks') {
        return new Response(JSON.stringify({ keys: [publicJwk] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url.pathname === '/token' && init.method.toUpperCase() === 'POST') {
        if (behaviorRef.current.tokenEndpoint503 === true) {
          return new Response(JSON.stringify({ error: 'temporarily_unavailable' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }

        const rawBody =
          typeof init.body === 'string'
            ? init.body
            : init.body instanceof URLSearchParams
              ? init.body.toString()
              : '';
        const params = new URLSearchParams(rawBody);
        const code = params.get('code') ?? '';
        const verifier = params.get('code_verifier') ?? '';
        const record = issuedCodes.get(code);
        if (record === undefined) {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        const computedChallenge = createHash('sha256').update(verifier).digest('base64url');
        if (computedChallenge !== record.codeChallenge) {
          return new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }

        const behavior = behaviorRef.current;
        const nowSec = Math.floor(Date.now() / 1000);
        const jwt = new SignJWT({
          sub: behavior.sub,
          email: behavior.email,
          email_verified: behavior.emailVerified,
          name: behavior.name,
          nonce: behavior.nonceOverride ?? record.nonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
          .setIssuer(behavior.issuerOverride ?? issuer)
          .setAudience(behavior.audienceOverride ?? 'test-client-id')
          .setIssuedAt(behavior.expired === true ? nowSec - 600 : nowSec)
          .setExpirationTime(behavior.expired === true ? nowSec - 300 : nowSec + 300);

        const idToken = await jwt.sign(privateKey);

        return new Response(
          JSON.stringify({
            access_token: 'opaque-test-access-token',
            token_type: 'Bearer',
            expires_in: 300,
            scope: behavior.scopeResponse ?? 'openid email profile',
            id_token: idToken,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      return new Response('Not found', { status: 404 });
    };

    return {
      issuer,
      customFetch,
      issueCode(nonce: string, codeChallenge: string): string {
        const code = `code_${String(issuedCodes.size + 1)}`;
        issuedCodes.set(code, { nonce, codeChallenge });
        return code;
      },
    };
  }

  it('requests identity-only scopes, accepts Google userinfo aliases on return, and verifies signed OIDC ID tokens', async () => {
    const behaviorRef: { current: MockTokenBehavior } = {
      current: {
        sub: 'google-oidc-sub-1',
        email: 'renee.calloway@example.com',
        emailVerified: true,
        name: 'Renee Calloway',
        scopeResponse:
          'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
      },
    };
    const mock = await createMockOidcFetch(behaviorRef);

    const provider = new OidcGoogleIdentityProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      issuerUrl: mock.issuer,
      customFetch: mock.customFetch,
    });

    const pkce = await provider.createPkcePair();
    const redirectUri = 'https://app.tapjob.invalid/api/auth/google/callback';
    const authUrl = new URL(
      await provider.buildAuthorizationUrl({
        state: 'state-token-123456',
        nonce: 'nonce-token-123456',
        codeChallenge: pkce.codeChallenge,
        redirectUri,
      }),
    );

    expect(authUrl.searchParams.get('scope')).toBe('openid email profile');
    expect(authUrl.searchParams.get('access_type')).toBeNull();
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('state')).toBe('state-token-123456');
    expect(authUrl.searchParams.get('nonce')).toBe('nonce-token-123456');

    const code = mock.issueCode('nonce-token-123456', pkce.codeChallenge);
    const identity = await provider.exchangeCallback({
      callbackUrl: new URL(`${redirectUri}?code=${code}&state=state-token-123456`),
      expectedState: 'state-token-123456',
      expectedNonce: 'nonce-token-123456',
      codeVerifier: pkce.codeVerifier,
      redirectUri,
    });

    expect(identity).toEqual({
      sub: 'google-oidc-sub-1',
      email: 'renee.calloway@example.com',
      emailVerified: true,
      displayName: 'Renee Calloway',
      grantedScopes: [
        'openid',
        'https://www.googleapis.com/auth/userinfo.email',
        'https://www.googleapis.com/auth/userinfo.profile',
      ],
    });
  });

  it('recovers cleanly after a transient discovery failure and classifies provider outages separately from invalid callbacks', async () => {
    const behaviorRef: { current: MockTokenBehavior } = {
      current: {
        sub: 'google-oidc-sub-retry',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        discoveryFailuresRemaining: 1,
      },
    };
    const mock = await createMockOidcFetch(behaviorRef);
    const provider = new OidcGoogleIdentityProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      issuerUrl: mock.issuer,
      customFetch: mock.customFetch,
    });
    const redirectUri = 'https://app.tapjob.invalid/api/auth/google/callback';
    const pkce = await provider.createPkcePair();

    // First discovery fails -> PROVIDER_ERROR (not cached permanently)
    await expect(
      provider.buildAuthorizationUrl({
        state: 'state-retry-1',
        nonce: 'nonce-retry-1',
        codeChallenge: pkce.codeChallenge,
        redirectUri,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof IdentityError && err.code === 'PROVIDER_ERROR');

    // Second attempt retries discovery and succeeds
    const authUrl = await provider.buildAuthorizationUrl({
      state: 'state-retry-2',
      nonce: 'nonce-retry-2',
      codeChallenge: pkce.codeChallenge,
      redirectUri,
    });
    expect(authUrl).toContain('state=state-retry-2');

    // Token endpoint 503 classifies as PROVIDER_ERROR
    behaviorRef.current.tokenEndpoint503 = true;
    const code = mock.issueCode('nonce-retry-2', pkce.codeChallenge);
    await expect(
      provider.exchangeCallback({
        callbackUrl: new URL(`${redirectUri}?code=${code}&state=state-retry-2`),
        expectedState: 'state-retry-2',
        expectedNonce: 'nonce-retry-2',
        codeVerifier: pkce.codeVerifier,
        redirectUri,
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof IdentityError && err.code === 'PROVIDER_ERROR');
  });

  it('rejects unverified email, wrong issuer, wrong audience, expired token, wrong nonce, and forbidden Drive/Gmail scopes as INVALID_CALLBACK', async () => {
    const behaviorRef: { current: MockTokenBehavior } = {
      current: {
        sub: 'google-oidc-sub-2',
        email: 'unverified@example.com',
        emailVerified: false,
        name: 'Unverified User',
      },
    };
    const mock = await createMockOidcFetch(behaviorRef);
    const provider = new OidcGoogleIdentityProvider({
      clientId: 'test-client-id',
      clientSecret: 'test-client-secret',
      issuerUrl: mock.issuer,
      customFetch: mock.customFetch,
    });
    const redirectUri = 'https://app.tapjob.invalid/api/auth/google/callback';

    const expectInvalidCallback = async (behavior: MockTokenBehavior, id: string) => {
      behaviorRef.current = behavior;
      const pkce = await provider.createPkcePair();
      const code = mock.issueCode(`nonce-${id}`, pkce.codeChallenge);
      await expect(
        provider.exchangeCallback({
          callbackUrl: new URL(`${redirectUri}?code=${code}&state=state-${id}`),
          expectedState: `state-${id}`,
          expectedNonce: `nonce-${id}`,
          codeVerifier: pkce.codeVerifier,
          redirectUri,
        }),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof IdentityError && err.code === 'INVALID_CALLBACK',
      );
    };

    // 1. Unverified email
    await expectInvalidCallback(
      {
        sub: 'sub-unverified',
        email: 'unverified@example.com',
        emailVerified: false,
        name: 'Unverified',
      },
      '1',
    );

    // 2. Drive scope rejected
    await expectInvalidCallback(
      {
        sub: 'sub-drive',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        scopeResponse: 'openid email https://www.googleapis.com/auth/drive.readonly',
      },
      '2',
    );

    // 3. Mismatched nonce
    await expectInvalidCallback(
      {
        sub: 'sub-nonce',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        nonceOverride: 'wrong-nonce',
      },
      '3',
    );

    // 4. Wrong issuer (verified by openid-client on back-channel ID token)
    await expectInvalidCallback(
      {
        sub: 'sub-iss',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        issuerOverride: 'https://evil-issuer.invalid',
      },
      '4',
    );

    // 5. Wrong audience
    await expectInvalidCallback(
      {
        sub: 'sub-aud',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        audienceOverride: 'some-other-client-id',
      },
      '5',
    );

    // 6. Expired ID token
    await expectInvalidCallback(
      {
        sub: 'sub-exp',
        email: 'renee@example.com',
        emailVerified: true,
        name: 'Renee',
        expired: true,
      },
      '6',
    );
  });
});
