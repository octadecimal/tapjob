import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type * as oidc from 'openid-client';
import { describe, expect, it } from 'vitest';
import { OidcGoogleIdentityProvider } from '../src/identity/index.js';

interface MockTokenBehavior {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  nonceOverride?: string;
  scopeResponse?: string;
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
        const idToken = await new SignJWT({
          sub: behavior.sub,
          email: behavior.email,
          email_verified: behavior.emailVerified,
          name: behavior.name,
          nonce: behavior.nonceOverride ?? record.nonce,
        })
          .setProtectedHeader({ alg: 'RS256', kid: 'test-key-1' })
          .setIssuer(issuer)
          .setAudience('test-client-id')
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(privateKey);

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

  it('requests identity-only scopes with PKCE/state/nonce and verifies signed OIDC ID tokens', async () => {
    const behaviorRef: { current: MockTokenBehavior } = {
      current: {
        sub: 'google-oidc-sub-1',
        email: 'renee.calloway@example.com',
        emailVerified: true,
        name: 'Renee Calloway',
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
      grantedScopes: ['openid', 'email', 'profile'],
    });
  });

  it('rejects unverified email, mismatched nonce, and forbidden Drive/Gmail scopes', async () => {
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

    // 1. Unverified email rejected
    const pkce1 = await provider.createPkcePair();
    const code1 = mock.issueCode('nonce-1', pkce1.codeChallenge);
    await expect(
      provider.exchangeCallback({
        callbackUrl: new URL(`${redirectUri}?code=${code1}&state=state-1`),
        expectedState: 'state-1',
        expectedNonce: 'nonce-1',
        codeVerifier: pkce1.codeVerifier,
        redirectUri,
      }),
    ).rejects.toThrow(/verified/i);

    // 2. Drive scope rejected
    behaviorRef.current = {
      sub: 'google-oidc-sub-3',
      email: 'renee@example.com',
      emailVerified: true,
      name: 'Renee',
      scopeResponse: 'openid email https://www.googleapis.com/auth/drive.readonly',
    };
    const pkce2 = await provider.createPkcePair();
    const code2 = mock.issueCode('nonce-2', pkce2.codeChallenge);
    await expect(
      provider.exchangeCallback({
        callbackUrl: new URL(`${redirectUri}?code=${code2}&state=state-2`),
        expectedState: 'state-2',
        expectedNonce: 'nonce-2',
        codeVerifier: pkce2.codeVerifier,
        redirectUri,
      }),
    ).rejects.toThrow(/identity-only/i);

    // 3. Mismatched nonce rejected by openid-client
    behaviorRef.current = {
      sub: 'google-oidc-sub-4',
      email: 'renee@example.com',
      emailVerified: true,
      name: 'Renee',
      nonceOverride: 'wrong-nonce',
    };
    const pkce3 = await provider.createPkcePair();
    const code3 = mock.issueCode('nonce-3', pkce3.codeChallenge);
    await expect(
      provider.exchangeCallback({
        callbackUrl: new URL(`${redirectUri}?code=${code3}&state=state-3`),
        expectedState: 'state-3',
        expectedNonce: 'nonce-3',
        codeVerifier: pkce3.codeVerifier,
        redirectUri,
      }),
    ).rejects.toThrow();
  });
});
