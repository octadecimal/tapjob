import { describe, expect, it } from 'vitest';
import {
  assertIdentityOnlyScopes,
  authSessionResponseSchema,
  createInvitationInputSchema,
  GOOGLE_IDENTITY_ONLY_SCOPES,
  GOOGLE_IDENTITY_SCOPE_ALIASES,
  IDENTITY_ROUTE_PATHS,
  invitationPreviewResponseSchema,
  parseInvitationId,
  parseSessionId,
  sanitizeReturnTarget,
  updateAccountStatusInputSchema,
} from './index.js';

describe('@tapjob/shared identity contracts', () => {
  it('allows only validated internal return targets, blocks post-parse path tricks, and strips secrets', () => {
    expect(IDENTITY_ROUTE_PATHS.signIn).toBe('/signin');
    expect(sanitizeReturnTarget('/')).toBe('/');
    expect(sanitizeReturnTarget('/admin')).toBe('/admin');
    expect(sanitizeReturnTarget('/openings?filter=ready')).toBe('/openings?filter=ready');
    expect(
      sanitizeReturnTarget(
        '/applications?status=needs&code=abc&state=xyz&token=secret&invite=tok&authError=cancelled#frag',
      ),
    ).toBe('/applications?status=needs');

    // Reject external origins, protocol-relative URLs, dot-segment double-slash normalization tricks, backslashes, API/auth routes
    expect(sanitizeReturnTarget('https://evil.example/phish')).toBe('/');
    expect(sanitizeReturnTarget('http://127.0.0.1:4183/admin')).toBe('/');
    expect(sanitizeReturnTarget('//evil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('/foo/..//evil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('/..//evil.example')).toBe('/');
    expect(sanitizeReturnTarget('/./..//evil.example')).toBe('/');
    expect(sanitizeReturnTarget('/\\evil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('/%5cevil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnTarget('/api/auth/session')).toBe('/');
    expect(sanitizeReturnTarget('/api')).toBe('/');
    expect(sanitizeReturnTarget('/invite')).toBe('/');
    expect(sanitizeReturnTarget('/invite/secret-token')).toBe('/');
    expect(sanitizeReturnTarget('/signin')).toBe('/');
    expect(sanitizeReturnTarget('/signin?returnTo=/admin')).toBe('/');
    expect(sanitizeReturnTarget('/sign-in')).toBe('/');
    expect(sanitizeReturnTarget('/sign-in/callback')).toBe('/');
    expect(sanitizeReturnTarget('   ', '/admin')).toBe('/admin');
    expect(sanitizeReturnTarget(null, '/admin')).toBe('/admin');
    expect(sanitizeReturnTarget(null, '/..//evil.example')).toBe('/');
    expect(sanitizeReturnTarget('/path\r\nSet-Cookie: a=b')).toBe('/');
  });

  it('enforces Google identity-only scopes, accepts official userinfo aliases on return, and rejects Drive/Gmail', () => {
    expect(GOOGLE_IDENTITY_ONLY_SCOPES).toEqual(['openid', 'email', 'profile']);
    expect(GOOGLE_IDENTITY_SCOPE_ALIASES).toEqual([
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
    ]);
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'email', 'profile']);
    }).not.toThrow();
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'email']);
    }).not.toThrow();

    // Returned callback scopes may use Google's official userinfo.email / userinfo.profile URIs
    expect(() => {
      assertIdentityOnlyScopes(
        [
          'openid',
          'https://www.googleapis.com/auth/userinfo.email',
          'https://www.googleapis.com/auth/userinfo.profile',
        ],
        { allowGoogleAliases: true },
      );
    }).not.toThrow();

    // Outbound requests still disallow URI aliases by default
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'https://www.googleapis.com/auth/userinfo.email']);
    }).toThrow(/identity-only/i);

    // Other scopes remain strictly rejected even with allowGoogleAliases: true
    expect(() => {
      assertIdentityOnlyScopes(
        ['openid', 'https://www.googleapis.com/auth/userinfo.email', 'https://www.googleapis.com/auth/gmail.readonly'],
        { allowGoogleAliases: true },
      );
    }).toThrow(/identity-only/i);
    expect(() => {
      assertIdentityOnlyScopes(
        ['openid', 'https://www.googleapis.com/auth/drive.readonly'],
        { allowGoogleAliases: true },
      );
    }).toThrow(/identity-only/i);
    expect(() => {
      assertIdentityOnlyScopes(['email', 'profile'], { allowGoogleAliases: true });
    }).toThrow(/openid/i);
  });

  it('rejects role escalation fields in account status updates and validates identity schemas', () => {
    expect(parseInvitationId('inv_abc123')).toBe('inv_abc123');
    expect(parseSessionId('ses_abc123')).toBe('ses_abc123');

    expect(updateAccountStatusInputSchema.parse({ status: 'disabled' })).toEqual({
      status: 'disabled',
    });
    expect(() =>
      updateAccountStatusInputSchema.parse({
        status: 'active',
        role: 'operator',
      }),
    ).toThrow();

    expect(createInvitationInputSchema.parse({ label: 'Renee', expiresInHours: 48 })).toEqual({
      label: 'Renee',
      expiresInHours: 48,
    });
    expect(() =>
      createInvitationInputSchema.parse({
        label: 'Renee',
        role: 'operator',
      }),
    ).toThrow();

    const preview = invitationPreviewResponseSchema.parse({
      status: 'valid',
      inviterDisplayName: 'Dana Whitfield',
      expiresAt: '2026-12-30T00:00:00.000Z',
    });
    expect(preview.status).toBe('valid');

    const unauth = authSessionResponseSchema.parse({
      authenticated: false,
      providerMode: 'fake',
    });
    expect(unauth.authenticated).toBe(false);
  });
});
