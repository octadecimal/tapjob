import { describe, expect, it } from 'vitest';
import {
  assertIdentityOnlyScopes,
  authSessionResponseSchema,
  createInvitationInputSchema,
  GOOGLE_IDENTITY_ONLY_SCOPES,
  invitationPreviewResponseSchema,
  parseInvitationId,
  parseSessionId,
  sanitizeReturnTarget,
  updateAccountStatusInputSchema,
} from './index.js';

describe('@tapjob/shared identity contracts', () => {
  it('allows only validated internal return targets and strips secrets from query strings', () => {
    expect(sanitizeReturnTarget('/')).toBe('/');
    expect(sanitizeReturnTarget('/admin')).toBe('/admin');
    expect(sanitizeReturnTarget('/openings?filter=ready')).toBe('/openings?filter=ready');
    expect(
      sanitizeReturnTarget(
        '/applications?status=needs&code=abc&state=xyz&token=secret&invite=tok&authError=cancelled#frag',
      ),
    ).toBe('/applications?status=needs');

    // Reject external origins, protocol-relative URLs, backslashes, API routes, invite routes, and schemes
    expect(sanitizeReturnTarget('https://evil.example/phish')).toBe('/');
    expect(sanitizeReturnTarget('http://127.0.0.1:4183/admin')).toBe('/');
    expect(sanitizeReturnTarget('//evil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('/\\evil.example/path')).toBe('/');
    expect(sanitizeReturnTarget('javascript:alert(1)')).toBe('/');
    expect(sanitizeReturnTarget('/api/auth/session')).toBe('/');
    expect(sanitizeReturnTarget('/api')).toBe('/');
    expect(sanitizeReturnTarget('/invite')).toBe('/');
    expect(sanitizeReturnTarget('/invite/secret-token')).toBe('/');
    expect(sanitizeReturnTarget('/signin')).toBe('/');
    expect(sanitizeReturnTarget('/signin?returnTo=/admin')).toBe('/');
    expect(sanitizeReturnTarget('   ', '/admin')).toBe('/admin');
    expect(sanitizeReturnTarget(null, '/admin')).toBe('/admin');
    expect(sanitizeReturnTarget('/path\r\nSet-Cookie: a=b')).toBe('/');
  });

  it('enforces Google identity-only scopes and rejects Drive or Gmail scopes', () => {
    expect(GOOGLE_IDENTITY_ONLY_SCOPES).toEqual(['openid', 'email', 'profile']);
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'email', 'profile']);
    }).not.toThrow();
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'email']);
    }).not.toThrow();
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'email', 'https://www.googleapis.com/auth/gmail.readonly']);
    }).toThrow(/identity-only/i);
    expect(() => {
      assertIdentityOnlyScopes(['openid', 'https://www.googleapis.com/auth/drive.readonly']);
    }).toThrow(/identity-only/i);
    expect(() => {
      assertIdentityOnlyScopes(['email', 'profile']);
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
