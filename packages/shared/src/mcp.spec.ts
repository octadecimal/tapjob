import { describe, expect, it } from 'vitest';
import {
  buildCopyableConnectPrompt,
  CONNECTION_ROUTE_PATHS,
  connectionStatusResponseSchema,
  MCP_DEFAULT_SCOPES,
  MCP_SCOPES,
  OAUTH_ENDPOINT_PATHS,
  parseMcpClientId,
  parseMcpGrantId,
  validateMcpScopes,
  validateOAuthRedirectUri,
  validateRegisteredRedirectUri,
} from './mcp.js';
import { sanitizeReturnPath } from './navigation.js';

describe('shared MCP and private OAuth contracts', () => {
  it('validates branded identifiers, canonical routes, and /connect return path preservation', () => {
    expect(parseMcpGrantId('grant_abc123')).toBe('grant_abc123');
    expect(parseMcpClientId('tapjob-chatgpt-private')).toBe('tapjob-chatgpt-private');
    expect(() => parseMcpGrantId('bad grant!')).toThrow();
    expect(CONNECTION_ROUTE_PATHS.connect).toBe('/connect');
    expect(CONNECTION_ROUTE_PATHS.consent).toBe('/connect/consent');
    expect(CONNECTION_ROUTE_PATHS.summary).toBe('/connect/done');
    expect(OAUTH_ENDPOINT_PATHS.protectedResourceMetadata).toBe(
      '/.well-known/oauth-protected-resource',
    );

    // Slice 4 sanitizeReturnPath preserves /connect and opaque resume ID while stripping OAuth secrets
    expect(sanitizeReturnPath('/connect/consent?resume=opaque_abc123')).toBe(
      '/connect/consent?resume=opaque_abc123',
    );
    expect(
      sanitizeReturnPath('/connect/consent?resume=opaque_abc123&state=secret&code=abc'),
    ).toBe('/connect/consent?resume=opaque_abc123');
  });

  it('validates minimal explicit MCP scopes and rejects unknown or disallowed scopes', () => {
    expect(validateMcpScopes(['tapjob:guidance:read', 'tapjob:account:read'])).toEqual([
      'tapjob:guidance:read',
      'tapjob:account:read',
    ]);
    expect(validateMcpScopes(['tapjob:guidance:read', 'tapjob:guidance:read'])).toEqual([
      'tapjob:guidance:read',
    ]);
    expect(() => validateMcpScopes([])).toThrow(/at least one scope/i);
    expect(() => validateMcpScopes(['admin:all'])).toThrow(/invalid or disallowed/i);
    expect(() =>
      validateMcpScopes(['tapjob:account:read'], ['tapjob:guidance:read']),
    ).toThrow(/not permitted/i);
    expect(MCP_DEFAULT_SCOPES).toEqual(['tapjob:guidance:read', 'tapjob:account:read']);
    expect(MCP_SCOPES).toContain('tapjob:records:write');
    expect(MCP_SCOPES).toContain('tapjob:forms:prepare');
  });

  it('enforces strict redirect URI registration and runtime validation', () => {
    expect(
      validateRegisteredRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect'),
    ).toBe('https://chatgpt.com/connector_platform_oauth_redirect');
    expect(() =>
      validateRegisteredRedirectUri('https://chatgpt.com/*'),
    ).toThrow();
    expect(() =>
      validateRegisteredRedirectUri('http://chatgpt.com/callback'),
    ).toThrow();

    const prodClient = {
      redirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
      allowLoopbackAnyPort: false,
    };

    expect(
      validateOAuthRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect', prodClient),
    ).toBe('https://chatgpt.com/connector_platform_oauth_redirect');

    // Reject HTTP non-loopback, prefix matches, fragments, credentials, host mismatch, javascript:
    expect(() =>
      validateOAuthRedirectUri('http://chatgpt.com/connector_platform_oauth_redirect', prodClient),
    ).toThrow();
    expect(() =>
      validateOAuthRedirectUri(
        'https://chatgpt.com/connector_platform_oauth_redirect/extra',
        prodClient,
      ),
    ).toThrow();
    expect(() =>
      validateOAuthRedirectUri(
        'https://chatgpt.com/connector_platform_oauth_redirect#frag',
        prodClient,
      ),
    ).toThrow();
    expect(() =>
      validateOAuthRedirectUri(
        'https://user:pass@chatgpt.com/connector_platform_oauth_redirect',
        prodClient,
      ),
    ).toThrow();
    expect(() =>
      validateOAuthRedirectUri('https://evil.example/connector_platform_oauth_redirect', prodClient),
    ).toThrow();
    expect(() => validateOAuthRedirectUri('javascript:alert(1)', prodClient)).toThrow();

    const loopbackClient = {
      redirectUris: ['http://127.0.0.1/oauth/callback'],
      allowLoopbackAnyPort: true,
    };
    expect(
      validateOAuthRedirectUri('http://127.0.0.1:54321/oauth/callback', loopbackClient),
    ).toBe('http://127.0.0.1:54321/oauth/callback');
    expect(() =>
      validateOAuthRedirectUri('http://127.0.0.1:54321/other-path', loopbackClient),
    ).toThrow();
    expect(() =>
      validateOAuthRedirectUri('http://evil.example:54321/oauth/callback', loopbackClient),
    ).toThrow();
  });

  it('builds a secret-free copyable prompt and validates connection status with manualConfig and refresh_needed', () => {
    const prompt = buildCopyableConnectPrompt();
    expect(prompt).toMatch(/show me the alert/i);
    expect(prompt).toMatch(/not yet saved/i);
    expect(prompt).toMatch(/keep the email/i);
    expect(prompt).toMatch(/retry/i);
    expect(prompt.length).toBeGreaterThan(20);
    expect(prompt).not.toMatch(/SAMPLE-|secret|token|bearer|code\s*[:=]/i);

    const parsed = connectionStatusResponseSchema.parse({
      state: 'refresh_needed',
      connected: false,
      mcpEndpointUrl: 'http://127.0.0.1:4196/mcp',
      manualConfig: {
        clientId: 'tapjob-chatgpt-private',
        authMethod: 'oauth2_pkce_s256',
        clientSecretRequired: false,
        recommendedScopes: ['tapjob:guidance:read', 'tapjob:account:read'],
        registeredRedirectUris: ['https://chatgpt.com/connector_platform_oauth_redirect'],
        externalCompatibilityNote:
          'External ChatGPT setup fields, callback URI acceptance, and token renewal remain unverified until the approved trial.',
      },
      copyablePrompt: prompt,
      guidance: {
        version: 1,
        updatedAt: '2026-12-22T22:00:00.000Z',
        summary: 'Current Tapjob rules.',
        instructions: ['Verify prerequisites on the server before taking action.'],
        outageGuidance: 'If Tapjob cannot be reached, tell the participant directly.',
        serverRules: {
          requireActiveAccount: true,
          requireExplicitWebApprovalForSubmission: true,
          requireVerifiedReadbackForConnection: true,
        },
      },
      skippedAt: null,
      lastReadbackAt: '2026-12-22T22:05:00.000Z',
      lastVerifiedAt: '2026-12-22T22:05:00.000Z',
      accessExpiresAt: null,
      activeGrantCount: 0,
      grants: [],
      participantDisplayName: 'Renee Calloway',
      participantEmail: 'renee@example.com',
      inviterDisplayName: 'Dana Whitfield',
    });

    expect(parsed.connected).toBe(false);
    expect(parsed.state).toBe('refresh_needed');
    expect(parsed.manualConfig.clientSecretRequired).toBe(false);
  });
});
