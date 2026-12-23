import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  type OAuthClientProvider,
  UnauthorizedError,
} from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  type OAuthClientInformationMixed,
  type OAuthClientMetadata,
  OAuthMetadataSchema,
  OAuthProtectedResourceMetadataSchema,
  type OAuthTokens,
  OAuthTokensSchema,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  sanitizeReturnPath,
  sanitizeReturnTarget,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createApp } from '../src/app.js';
import {
  CSRF_HEADER_NAME,
  IdentityService,
  REQUESTED_WITH_HEADER_NAME,
} from '../src/identity/index.js';
import {
  computePkceS256Challenge,
  McpGuidanceService,
  McpToolRegistry,
} from '../src/mcp/index.js';
import { RecordsService } from '../src/records/index.js';

interface TestSessionAgent {
  readonly agent: ReturnType<typeof request.agent>;
  readonly csrfToken: string;
  readonly participantId: string;
}

const sessionPayloadSchema = z.object({
  authenticated: z.literal(true),
  csrfToken: z.string(),
  participant: z.object({
    participantId: z.string(),
  }),
});

const toolTextContentSchema = z.object({
  type: z.literal('text'),
  text: z.string(),
});

function createPkcePair(): { readonly verifier: string; readonly challenge: string } {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: computePkceS256Challenge(verifier) };
}

function parseToolJson(result: unknown): Record<string, unknown> {
  const parsed = z.object({ content: z.array(toolTextContentSchema) }).parse(result);
  const first = parsed.content[0];
  if (first === undefined) {
    throw new Error('Expected text content from MCP tool');
  }
  return z.record(z.string(), z.unknown()).parse(JSON.parse(first.text));
}

async function signInFakeAccount(
  app: NestExpressApplication,
  origin: string,
  account: { readonly googleSub: string; readonly email: string; readonly displayName: string },
  inviteToken?: string,
): Promise<TestSessionAgent> {
  const agent = request.agent(app.getHttpServer());
  const startBody = inviteToken !== undefined ? { inviteToken } : {};

  const startRes = await agent
    .post('/api/auth/google/start')
    .set('origin', origin)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send(startBody)
    .expect(200);

  const authUrl = new URL(
    z.object({ authorizationUrl: z.string() }).parse(startRes.body).authorizationUrl,
    origin,
  );
  const state = authUrl.searchParams.get('state') ?? '';

  const completeRes = await agent
    .post('/api/auth/fake-google/complete')
    .set('origin', origin)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send({
      state,
      action: 'approve',
      googleSub: account.googleSub,
      email: account.email,
      displayName: account.displayName,
    })
    .expect(200);

  const callbackUrl = new URL(
    z.object({ callbackUrl: z.string() }).parse(completeRes.body).callbackUrl,
    origin,
  );
  await agent.get(`${callbackUrl.pathname}${callbackUrl.search}`).expect(303);

  const sessionRes = await agent.get('/api/auth/session').expect(200);
  const session = sessionPayloadSchema.parse(sessionRes.body);
  return {
    agent,
    csrfToken: session.csrfToken,
    participantId: session.participant.participantId,
  };
}

async function issueAuthorizedCodeOnly(options: {
  readonly app: NestExpressApplication;
  readonly origin: string;
  readonly participantSession: TestSessionAgent;
  readonly clientId?: string;
  readonly redirectUri?: string;
  readonly scope?: string;
  readonly state?: string;
}): Promise<{
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly state: string;
}> {
  const clientId = options.clientId ?? 'tapjob-local-synthetic';
  const redirectUri = options.redirectUri ?? 'http://127.0.0.1:49999/oauth/callback';
  const scope = options.scope ?? 'tapjob:guidance:read tapjob:account:read';
  const state = options.state ?? `st_${randomBytes(8).toString('hex')}`;
  const pkce = createPkcePair();

  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    scope,
    state,
    resource: `${options.origin}/mcp`,
  });

  const authorizeRes = await request(options.app.getHttpServer())
    .get(`/oauth/authorize?${authParams.toString()}`)
    .expect(303);

  const consentLocation = authorizeRes.headers.location ?? '';
  const consentUrl = new URL(consentLocation, options.origin);
  const resumeId = consentUrl.searchParams.get('resume') ?? '';

  // Verify consent preview conveys the exact validated destination
  const previewRes = await options.participantSession.agent
    .get(`/api/mcp/oauth/consent/${encodeURIComponent(resumeId)}`)
    .expect(200);
  expect(z.object({ redirectUri: z.string() }).parse(previewRes.body).redirectUri).toBe(
    redirectUri,
  );

  const decisionRes = await options.participantSession.agent
    .post(`/api/mcp/oauth/consent/${encodeURIComponent(resumeId)}/decision`)
    .set('origin', options.origin)
    .set(CSRF_HEADER_NAME, options.participantSession.csrfToken)
    .send({ decision: 'allow' })
    .expect(200);

  const redirectBack = new URL(
    z.object({ decision: z.literal('allow'), redirectUrl: z.string() }).parse(decisionRes.body)
      .redirectUrl,
  );
  expect(redirectBack.searchParams.get('state')).toBe(state);
  const code = redirectBack.searchParams.get('code') ?? '';
  expect(code.length).toBeGreaterThan(20);

  return {
    code,
    verifier: pkce.verifier,
    redirectUri,
    clientId,
    state,
  };
}

async function authorizeAndExchangeTokens(options: {
  readonly app: NestExpressApplication;
  readonly origin: string;
  readonly participantSession: TestSessionAgent;
  readonly clientId?: string;
  readonly redirectUri?: string;
  readonly scope?: string;
  readonly state?: string;
}): Promise<{
  readonly accessToken: string;
  readonly refreshToken: string | undefined;
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
}> {
  const issued = await issueAuthorizedCodeOnly(options);
  const tokenRes = await request(options.app.getHttpServer())
    .post('/oauth/token')
    .type('form')
    .send({
      grant_type: 'authorization_code',
      client_id: issued.clientId,
      code: issued.code,
      redirect_uri: issued.redirectUri,
      code_verifier: issued.verifier,
      resource: `${options.origin}/mcp`,
    })
    .expect(200);

  const tokens = OAuthTokensSchema.parse(tokenRes.body);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    code: issued.code,
    verifier: issued.verifier,
    redirectUri: issued.redirectUri,
    clientId: issued.clientId,
  };
}

async function createSyntheticMcpClient(
  mcpUrl: string,
  accessToken: string,
): Promise<{ readonly client: Client; readonly close: () => Promise<void> }> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
  const client = new Client({
    name: 'tapjob-synthetic-test-client',
    version: '1.0.0',
  });
  await client.connect(transport);
  return {
    client,
    close: async () => {
      await client.close();
      await transport.close();
    },
  };
}

describe('Tapjob Slice 6: Private OAuth 2.1 + Remote MCP Connection', () => {
  let app: NestExpressApplication | undefined;
  const tempDirs: string[] = [];

  afterEach(async () => {
    if (app !== undefined) {
      await app.close();
      app = undefined;
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves well-known metadata before SPA fallback, validates redirects/PKCE/audience, rejects GET/DELETE 405, and runs full OAuth + MCP lifecycle', async () => {
    const webDistCandidate = resolve(import.meta.dirname, '../../web/dist');
    const webDistDir = existsSync(resolve(webDistCandidate, 'index.html'))
      ? webDistCandidate
      : undefined;

    app = await createApp({
      dbPath: ':memory:',
      quiet: true,
      ...(webDistDir !== undefined ? { webDistDir } : {}),
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-op-sub',
          email: 'dana@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      mcp: {
        chatgptRedirectUris: ['https://chatgpt.com/custom-exact-callback'],
      },
    });
    await app.listen(0, '127.0.0.1');
    const origin = (await app.getUrl()).replace('[::1]', '127.0.0.1');

    // 1. Well-known metadata routes are served as JSON before SPA fallback
    const prmRes = await request(app.getHttpServer())
      .get('/.well-known/oauth-protected-resource')
      .expect(200);
    const prm = OAuthProtectedResourceMetadataSchema.parse(prmRes.body);
    expect(prm.resource).toBe(`${origin}/mcp`);
    expect(prm.authorization_servers).toEqual([origin]);

    const prmMcpRes = await request(app.getHttpServer())
      .get('/.well-known/oauth-protected-resource/mcp')
      .expect(200);
    expect(OAuthProtectedResourceMetadataSchema.parse(prmMcpRes.body).resource).toBe(
      `${origin}/mcp`,
    );

    const asMetaRes = await request(app.getHttpServer())
      .get('/.well-known/oauth-authorization-server')
      .expect(200);
    const asMeta = OAuthMetadataSchema.parse(asMetaRes.body);
    expect(asMeta.issuer).toBe(origin);
    expect(asMeta.authorization_endpoint).toBe(`${origin}/oauth/authorize`);
    expect(asMeta.token_endpoint).toBe(`${origin}/oauth/token`);
    expect(asMeta.revocation_endpoint).toBe(`${origin}/oauth/revoke`);
    expect(asMeta.code_challenge_methods_supported).toEqual(['S256']);

    if (webDistDir !== undefined) {
      const spaRes = await request(app.getHttpServer()).get('/connect').expect(200);
      expect(spaRes.headers['content-type']).toMatch(/text\/html/i);
    }

    // 2. Non-loopback Host rejected in fake mode on well-known, oauth, and mcp routes
    await request(app.getHttpServer())
      .get('/.well-known/oauth-protected-resource')
      .set('host', 'evil.example')
      .expect(403);
    await request(app.getHttpServer())
      .post('/mcp')
      .set('host', 'evil.example')
      .expect(403);

    // 3. Invalid client or unregistered redirect URI -> 4xx JSON directly (NEVER redirects!)
    const pkce = createPkcePair();
    await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'unknown-client',
        redirect_uri: 'https://evil.example/cb',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
      })
      .expect(401);

    await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'tapjob-chatgpt-private',
        redirect_uri: 'https://evil.example/cb',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
      })
      .expect(400);

    // Custom exact HTTPS callback configured via chatgptRedirectUris IS accepted
    const customExactAuth = await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'tapjob-chatgpt-private',
        redirect_uri: 'https://chatgpt.com/custom-exact-callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        state: 'exact-cb-ok',
      })
      .expect(303);
    expect(customExactAuth.headers.location).toMatch(/^\/connect\/consent\?resume=[A-Za-z0-9_-]+$/);

    // AFTER client_id + redirect_uri are validated, OAuth errors safely redirect to trusted callback!
    const plainPkceErr = await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'tapjob-local-synthetic',
        redirect_uri: 'http://127.0.0.1:49999/oauth/callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'plain',
        state: 'err-state-1',
      })
      .expect(303);
    const plainErrUrl = new URL(plainPkceErr.headers.location ?? '');
    expect(plainErrUrl.origin).toBe('http://127.0.0.1:49999');
    expect(plainErrUrl.searchParams.get('error')).toBe('invalid_request');
    expect(plainErrUrl.searchParams.get('state')).toBe('err-state-1');

    const wrongAudienceErr = await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'tapjob-local-synthetic',
        redirect_uri: 'http://127.0.0.1:49999/oauth/callback',
        code_challenge: pkce.challenge,
        code_challenge_method: 'S256',
        resource: 'https://other-server.example/mcp',
        state: 'err-state-2',
      })
      .expect(303);
    const audienceErrUrl = new URL(wrongAudienceErr.headers.location ?? '');
    expect(audienceErrUrl.searchParams.get('error')).toBe('invalid_target');
    expect(audienceErrUrl.searchParams.get('state')).toBe('err-state-2');

    const dupParamErr = await request(app.getHttpServer())
      .get(
        `/oauth/authorize?response_type=code&client_id=tapjob-local-synthetic&redirect_uri=${encodeURIComponent('http://127.0.0.1:49999/oauth/callback')}&code_challenge=${pkce.challenge}&code_challenge_method=S256&resource=${encodeURIComponent(`${origin}/mcp`)}&resource=https://evil.example/mcp`,
      )
      .expect(303);
    expect(new URL(dupParamErr.headers.location ?? '').searchParams.get('error')).toBe(
      'invalid_request',
    );

    // 4. Create two active participant accounts via invitations
    const identityService = app.get(IdentityService);
    const recordsService = app.get(RecordsService);
    const guidanceService = app.get(McpGuidanceService);
    const toolRegistry = app.get(McpToolRegistry);

    const operator = identityService.bootstrapOperator({
      googleSub: 'fake-op-sub',
      email: 'dana@example.com',
      displayName: 'Dana Whitfield',
    });
    const invA = identityService.createInvitation(operator, { label: 'Renee' });
    const invB = identityService.createInvitation(operator, { label: 'Alex' });
    expect(invA.rawToken).not.toBeNull();
    expect(invB.rawToken).not.toBeNull();

    const sessionA = await signInFakeAccount(
      app,
      origin,
      {
        googleSub: 'fake-renee-sub',
        email: 'renee@example.com',
        displayName: 'Renee Calloway',
      },
      invA.rawToken ?? '',
    );
    const sessionB = await signInFakeAccount(
      app,
      origin,
      {
        googleSub: 'fake-alex-sub',
        email: 'alex@example.com',
        displayName: 'Alex Rivera',
      },
      invB.rawToken ?? '',
    );

    // Seed one record per participant to prove strict owner isolation
    recordsService.saveLead({
      participantId: parseParticipantId(sessionA.participantId),
      postingId: parsePostingId('post-northgate-a'),
      postingVersion: 'v1',
      title: 'Receiving Clerk',
      employer: 'Northgate Hardware',
      status: 'ready',
      source: 'controlled_catalog',
      lastCheckedAt: '2026-12-22T20:00:00.000Z',
      operationKey: parseOperationKey('op-seed-a'),
    });
    recordsService.saveLead({
      participantId: parseParticipantId(sessionB.participantId),
      postingId: parsePostingId('post-secret-b'),
      postingVersion: 'v1',
      title: 'Private Role For Alex Only',
      employer: 'Cascade Supply',
      status: 'ready',
      source: 'controlled_catalog',
      lastCheckedAt: '2026-12-22T20:00:00.000Z',
      operationKey: parseOperationKey('op-seed-b'),
    });

    // 5. Opaque server-side resume ID survives BOTH sanitizeReturnTarget AND Slice 4 sanitizeReturnPath
    const denyPkce = createPkcePair();
    const denyAuthRes = await request(app.getHttpServer())
      .get('/oauth/authorize')
      .query({
        response_type: 'code',
        client_id: 'tapjob-local-synthetic',
        redirect_uri: 'http://127.0.0.1:49999/oauth/callback',
        code_challenge: denyPkce.challenge,
        code_challenge_method: 'S256',
        scope: 'tapjob:guidance:read',
        state: 'secret-client-oauth-state-123',
        resource: `${origin}/mcp`,
      })
      .expect(303);

    const denyConsentLocation = denyAuthRes.headers.location ?? '';
    expect(denyConsentLocation).toMatch(/^\/connect\/consent\?resume=[A-Za-z0-9_-]+$/);
    expect(denyConsentLocation).not.toContain('secret-client-oauth-state-123');
    expect(sanitizeReturnTarget(denyConsentLocation)).toBe(denyConsentLocation);
    expect(sanitizeReturnPath(denyConsentLocation)).toBe(denyConsentLocation);

    const denyResumeId = new URL(denyConsentLocation, origin).searchParams.get('resume') ?? '';

    // Unauthenticated consent preview & missing CSRF consent decision are rejected
    await request(app.getHttpServer())
      .get(`/api/mcp/oauth/consent/${encodeURIComponent(denyResumeId)}`)
      .expect(401);
    await sessionA.agent
      .post(`/api/mcp/oauth/consent/${encodeURIComponent(denyResumeId)}/decision`)
      .set('origin', origin)
      .send({ decision: 'deny' })
      .expect(403);

    // 6. Consent denial redirects with error=access_denied and state; resume cannot be reused
    const denyDecisionRes = await sessionA.agent
      .post(`/api/mcp/oauth/consent/${encodeURIComponent(denyResumeId)}/decision`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, sessionA.csrfToken)
      .send({ decision: 'deny' })
      .expect(200);

    const denyRedirect = new URL(
      z.object({ decision: z.literal('deny'), redirectUrl: z.string() }).parse(denyDecisionRes.body)
        .redirectUrl,
    );
    expect(denyRedirect.origin).toBe('http://127.0.0.1:49999');
    expect(denyRedirect.searchParams.get('error')).toBe('access_denied');
    expect(denyRedirect.searchParams.get('state')).toBe('secret-client-oauth-state-123');
    expect(denyRedirect.searchParams.get('code')).toBeNull();

    await sessionA.agent
      .post(`/api/mcp/oauth/consent/${encodeURIComponent(denyResumeId)}/decision`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, sessionA.csrfToken)
      .send({ decision: 'allow' })
      .expect(400);

    // 7. Skipping in UI records skipped state, exposes truthful no-secret manualConfig
    await sessionA.agent
      .post('/api/mcp/connection/skip')
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, sessionA.csrfToken)
      .expect(200);

    const skippedStatus = await sessionA.agent.get('/api/mcp/connection').expect(200);
    expect(skippedStatus.body).toMatchObject({
      state: 'skipped',
      connected: false,
      manualConfig: {
        clientId: 'tapjob-chatgpt-private',
        authMethod: 'oauth2_pkce_s256',
        clientSecretRequired: false,
      },
    });
    expect(
      z.object({ copyablePrompt: z.string() }).parse(skippedStatus.body).copyablePrompt,
    ).not.toMatch(/SAMPLE-|secret|token|bearer/i);

    // 8. Authorize grant for Renee (Participant A) and verify pending_readback before readback
    const tokensA = await authorizeAndExchangeTokens({
      app,
      origin,
      participantSession: sessionA,
      scope: 'tapjob:guidance:read tapjob:account:read',
    });

    const pendingStatus = await sessionA.agent.get('/api/mcp/connection').expect(200);
    expect(pendingStatus.body).toMatchObject({
      state: 'pending_readback',
      connected: false,
      activeGrantCount: 1,
      lastReadbackAt: null,
      lastVerifiedAt: null,
    });

    // Reject missing Bearer token and query-string access_token on /mcp
    const unauthMcp = await request(app.getHttpServer()).post('/mcp').send({}).expect(401);
    expect(unauthMcp.headers['www-authenticate']).toContain(
      `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
    );
    await request(app.getHttpServer())
      .post(`/mcp?access_token=${encodeURIComponent(tokensA.accessToken)}`)
      .send({})
      .expect(401);

    // Finding (4): Stateless MCP explicitly rejects idle GET and DELETE with 405 + Allow: POST
    const getMcpRes = await request(app.getHttpServer())
      .get('/mcp')
      .set('Authorization', `Bearer ${tokensA.accessToken}`)
      .set('Accept', 'text/event-stream')
      .expect(405);
    expect(getMcpRes.headers.allow).toBe('POST');

    const deleteMcpRes = await request(app.getHttpServer())
      .delete('/mcp')
      .set('Authorization', `Bearer ${tokensA.accessToken}`)
      .expect(405);
    expect(deleteMcpRes.headers.allow).toBe('POST');

    // 9. Connect real @modelcontextprotocol/sdk synthetic MCP client as Participant A
    const mcpA = await createSyntheticMcpClient(`${origin}/mcp`, tokensA.accessToken);
    try {
      const prereqBefore = await mcpA.client.callTool({
        name: 'tapjob_check_prerequisites',
        arguments: { skipChecks: true },
      });
      expect(prereqBefore.isError).toBe(true);
      expect(parseToolJson(prereqBefore).code).toBe('PREREQUISITE_FAILED');

      const guidanceResult = await mcpA.client.callTool({
        name: 'tapjob_get_guidance',
        arguments: {},
      });
      expect(guidanceResult.isError).not.toBe(true);
      const guidanceData = parseToolJson(guidanceResult);
      expect(guidanceData.authSource).toBe('mcp_grant');
      expect(guidanceData.participantId).toBe(sessionA.participantId);
      expect(z.object({ version: z.number() }).parse(guidanceData.guidance).version).toBe(1);

      const prereqAfter = await mcpA.client.callTool({
        name: 'tapjob_check_prerequisites',
        arguments: {},
      });
      expect(prereqAfter.isError).not.toBe(true);
      expect(parseToolJson(prereqAfter)).toMatchObject({
        prerequisitesSatisfied: true,
        authSource: 'mcp_grant',
        serverRulesEnforced: true,
      });

      const stateResult = await mcpA.client.callTool({
        name: 'tapjob_get_account_state',
        arguments: {},
      });
      expect(stateResult.isError).not.toBe(true);
      const stateData = parseToolJson(stateResult);
      const records = z
        .array(z.object({ title: z.string(), employer: z.string() }))
        .parse(stateData.records);
      expect(records).toHaveLength(1);
      expect(records[0]?.title).toBe('Receiving Clerk');
      expect(JSON.stringify(stateData)).not.toContain('Private Role For Alex Only');
    } finally {
      await mcpA.close();
    }

    const connectedStatus = await sessionA.agent.get('/api/mcp/connection').expect(200);
    expect(connectedStatus.body).toMatchObject({
      state: 'connected',
      connected: true,
    });
    const firstVerifiedAt = z
      .object({ lastVerifiedAt: z.string().nullable(), accessExpiresAt: z.string().nullable() })
      .parse(connectedStatus.body);
    expect(firstVerifiedAt.lastVerifiedAt).not.toBeNull();
    expect(firstVerifiedAt.accessExpiresAt).not.toBeNull();

    // Finding (2): Replacement grant requires its OWN fresh readback (never inherits prior grant's readback!)
    const replacementTokensA = await authorizeAndExchangeTokens({
      app,
      origin,
      participantSession: sessionA,
      scope: 'tapjob:guidance:read tapjob:account:read',
    });
    const replacementPending = await sessionA.agent.get('/api/mcp/connection').expect(200);
    expect(replacementPending.body).toMatchObject({
      state: 'pending_readback',
      connected: false,
      lastReadbackAt: null,
      lastVerifiedAt: firstVerifiedAt.lastVerifiedAt,
    });
    // Superseded Grant 1 token is immediately rejected
    await request(app.getHttpServer())
      .post('/mcp')
      .set('Authorization', `Bearer ${tokensA.accessToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    // 10. Dynamic runtime guidance update is immediately visible to a fresh MCP client
    const updatedGuidance = guidanceService.updateGuidance({
      summary: 'Updated central Tapjob rules v2.',
      instructions: ['Always recheck the current posting version before filling any form.'],
      outageGuidance: 'Show unsaved alert to participant if Tapjob is unreachable.',
    });
    expect(updatedGuidance.version).toBe(2);

    const freshClientA = await createSyntheticMcpClient(
      `${origin}/mcp`,
      replacementTokensA.accessToken,
    );
    try {
      const resourceRead = await freshClientA.client.readResource({
        uri: 'tapjob://guidance/current',
      });
      const firstContent = resourceRead.contents[0];
      expect(firstContent && 'text' in firstContent ? firstContent.text : '').toContain(
        'Updated central Tapjob rules v2.',
      );

      const freshGuidanceTool = await freshClientA.client.callTool({
        name: 'tapjob_get_guidance',
        arguments: {},
      });
      expect(
        z
          .object({ version: z.number(), summary: z.string() })
          .parse(parseToolJson(freshGuidanceTool).guidance),
      ).toMatchObject({
        version: 2,
        summary: 'Updated central Tapjob rules v2.',
      });
    } finally {
      await freshClientA.close();
    }

    // Replacement grant now shows connected after its own readback
    const replacementConnected = await sessionA.agent.get('/api/mcp/connection').expect(200);
    expect(replacementConnected.body).toMatchObject({
      state: 'connected',
      connected: true,
    });

    // 11. Insufficient scope: grant with only tapjob:guidance:read cannot call tapjob_get_account_state
    const narrowTokensB = await authorizeAndExchangeTokens({
      app,
      origin,
      participantSession: sessionB,
      scope: 'tapjob:guidance:read',
    });
    const mcpNarrowB = await createSyntheticMcpClient(`${origin}/mcp`, narrowTokensB.accessToken);
    try {
      const okGuidance = await mcpNarrowB.client.callTool({
        name: 'tapjob_verify_connection',
        arguments: {},
      });
      expect(okGuidance.isError).not.toBe(true);

      const deniedAccount = await mcpNarrowB.client.callTool({
        name: 'tapjob_get_account_state',
        arguments: {},
      });
      expect(deniedAccount.isError).toBe(true);
      expect(parseToolJson(deniedAccount)).toMatchObject({
        code: 'INSUFFICIENT_SCOPE',
        error: 'insufficient_scope',
        requiredScopes: ['tapjob:account:read'],
      });
    } finally {
      await mcpNarrowB.close();
    }

    // 12. Downstream Slice 9/10 tool registry seam enforces active scoped grants, fresh verification, strict input schemas, and output schemas
    let seamHandlerCalls = 0;
    toolRegistry.registerTool({
      name: 'tapjob_test_seam_write',
      title: 'Test Seam Write Tool',
      description: 'Verifies Slice 9/10 registration seam.',
      requiredScopes: ['tapjob:records:write'],
      inputShape: { note: z.string().min(1) },
      outputSchema: z.object({
        note: z.string().min(1),
        participantId: z.string(),
        authSource: z.literal('mcp_grant'),
        verifiedAt: z.iso.datetime(),
      }),
      handler: (input, context) => {
        seamHandlerCalls += 1;
        return {
          summaryText: 'Recorded',
          data: {
            note: input.note,
            participantId: context.participant.participantId,
            authSource: context.participant.authSource,
            verifiedAt: context.verifiedAt,
          },
        };
      },
    });

    const mcpCheckSeam = await createSyntheticMcpClient(
      `${origin}/mcp`,
      replacementTokensA.accessToken,
    );
    try {
      const deniedWrite = await mcpCheckSeam.client.callTool({
        name: 'tapjob_test_seam_write',
        arguments: { note: 'hello' },
      });
      expect(deniedWrite.isError).toBe(true);
      expect(parseToolJson(deniedWrite).code).toBe('INSUFFICIENT_SCOPE');
      expect(seamHandlerCalls).toBe(0);
    } finally {
      await mcpCheckSeam.close();
    }

    // Grant with tapjob:records:write verifies advertised additionalProperties:false, strict unknown-arg rejection before handler, empty-arg tools, and validated output
    const writeTokensA = await authorizeAndExchangeTokens({
      app,
      origin,
      participantSession: sessionA,
      scope: 'tapjob:guidance:read tapjob:records:write',
    });
    const mcpWriteA = await createSyntheticMcpClient(`${origin}/mcp`, writeTokensA.accessToken);
    try {
      const advertisedTools = await mcpWriteA.client.listTools();
      const advertisedSeamTool = advertisedTools.tools.find(
        (tool) => tool.name === 'tapjob_test_seam_write',
      );
      const advertisedGuidanceTool = advertisedTools.tools.find(
        (tool) => tool.name === 'tapjob_get_guidance',
      );
      expect(advertisedSeamTool?.inputSchema.additionalProperties).toBe(false);
      expect(advertisedGuidanceTool?.inputSchema.additionalProperties).toBe(false);

      const toolTextContentSchema = z.object({
        content: z.array(z.object({ text: z.string() })).min(1),
      });

      // Unknown arguments fail at the SDK boundary with an input validation error and never invoke the tool handler
      const unknownArgWrite = await mcpWriteA.client.callTool({
        name: 'tapjob_test_seam_write',
        arguments: { note: 'seam-verified', unexpectedFlag: true },
      });
      expect(unknownArgWrite.isError).toBe(true);
      const unknownArgWriteText = toolTextContentSchema.parse(unknownArgWrite).content[0]?.text ?? '';
      expect(unknownArgWriteText).toContain('Unrecognized key');
      expect(unknownArgWriteText).toContain('unexpectedFlag');
      expect(seamHandlerCalls).toBe(0);

      // Unknown arguments also fail on empty-argument tools, while empty {} and omitted arguments still succeed
      const unknownArgGuidance = await mcpWriteA.client.callTool({
        name: 'tapjob_get_guidance',
        arguments: { unexpectedKey: 'nope' },
      });
      expect(unknownArgGuidance.isError).toBe(true);
      const unknownArgGuidanceText =
        toolTextContentSchema.parse(unknownArgGuidance).content[0]?.text ?? '';
      expect(unknownArgGuidanceText).toContain('Unrecognized key');
      expect(unknownArgGuidanceText).toContain('unexpectedKey');

      const emptyObjGuidance = await mcpWriteA.client.callTool({
        name: 'tapjob_get_guidance',
        arguments: {},
      });
      expect(emptyObjGuidance.isError).not.toBe(true);

      const omittedArgGuidance = await mcpWriteA.client.callTool({
        name: 'tapjob_get_guidance',
      });
      expect(omittedArgGuidance.isError).not.toBe(true);

      const okWrite = await mcpWriteA.client.callTool({
        name: 'tapjob_test_seam_write',
        arguments: { note: 'seam-verified' },
      });
      expect(okWrite.isError).not.toBe(true);
      expect(seamHandlerCalls).toBe(1);
      expect(parseToolJson(okWrite)).toMatchObject({
        note: 'seam-verified',
        participantId: sessionA.participantId,
        authSource: 'mcp_grant',
      });
    } finally {
      await mcpWriteA.close();
    }

    // 13. Authorization code replay revokes the grant previously issued from that code!
    await request(app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        client_id: writeTokensA.clientId,
        code: writeTokensA.code,
        redirect_uri: writeTokensA.redirectUri,
        code_verifier: writeTokensA.verifier,
        resource: `${origin}/mcp`,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/mcp')
      .set('Authorization', `Bearer ${writeTokensA.accessToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    // 14. Finding (3): Permanent transactional revocation on account disable (including UNUSED codes);
    // re-enabling the account MUST NOT revive either the grant or the unused code!
    const unusedCodeB = await issueAuthorizedCodeOnly({
      app,
      origin,
      participantSession: sessionB,
      scope: 'tapjob:guidance:read',
    });

    const grantsBRes = await sessionB.agent.get('/api/mcp/connection').expect(200);
    const grantBId = z
      .object({ grants: z.array(z.object({ id: z.string() })) })
      .parse(grantsBRes.body).grants[0]?.id;
    expect(grantBId).toBeDefined();

    // Cross-account revocation isolation
    await sessionA.agent
      .post(`/api/mcp/grants/${encodeURIComponent(grantBId ?? '')}/revoke`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, sessionA.csrfToken)
      .expect(404);

    // Operator disables Participant B -> permanently revokes grants AND consumes unused auth codes
    identityService.setAccountStatus(operator, parseParticipantId(sessionB.participantId), 'disabled');

    // Operator RE-ENABLES Participant B -> old grant AND old unused code MUST remain permanently dead!
    identityService.setAccountStatus(operator, parseParticipantId(sessionB.participantId), 'active');

    await request(app.getHttpServer())
      .post('/mcp')
      .set('Authorization', `Bearer ${narrowTokensB.accessToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    if (narrowTokensB.refreshToken !== undefined) {
      await request(app.getHttpServer())
        .post('/oauth/token')
        .type('form')
        .send({
          grant_type: 'refresh_token',
          client_id: narrowTokensB.clientId,
          refresh_token: narrowTokensB.refreshToken,
          resource: `${origin}/mcp`,
        })
        .expect(400);
    }

    // Unused code created before disable cannot be redeemed after re-enable!
    await request(app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'authorization_code',
        client_id: unusedCodeB.clientId,
        code: unusedCodeB.code,
        redirect_uri: unusedCodeB.redirectUri,
        code_verifier: unusedCodeB.verifier,
        resource: `${origin}/mcp`,
      })
      .expect(400);
  });

  it('distinguishes refresh_needed from connected/reconnection_required, verifies SDK OAuthClientProvider flow, and handles expiry/replay/revocation', async () => {
    app = await createApp({
      dbPath: ':memory:',
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-op-exp',
          email: 'dana@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      mcp: {
        accessTokenTtlSeconds: 1,
        refreshTokenTtlSeconds: 4,
      },
    });
    await app.listen(0, '127.0.0.1');
    const origin = (await app.getUrl()).replace('[::1]', '127.0.0.1');

    const identityService = app.get(IdentityService);
    const operator = identityService.bootstrapOperator({
      googleSub: 'fake-op-exp',
      email: 'dana@example.com',
      displayName: 'Dana Whitfield',
    });
    const inv = identityService.createInvitation(operator, { label: 'Renee SDK OAuth' });
    const session = await signInFakeAccount(
      app,
      origin,
      {
        googleSub: 'fake-renee-exp',
        email: 'renee.exp@example.com',
        displayName: 'Renee Calloway',
      },
      inv.rawToken ?? '',
    );

    // Finding (1) + (4): Exercise established @modelcontextprotocol/sdk OAuthClientProvider + StreamableHTTPClientTransport!
    let savedTokens: OAuthTokens | undefined;
    let savedVerifier = '';
    let capturedAuthUrl: URL | undefined;
    const sdkRedirectUri = 'http://127.0.0.1:49991/oauth/callback';

    const sdkAuthProvider: OAuthClientProvider = {
      get redirectUrl() {
        return sdkRedirectUri;
      },
      get clientMetadata(): OAuthClientMetadata {
        return {
          redirect_uris: [sdkRedirectUri],
          token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          client_name: 'Local Synthetic MCP Client',
          scope: 'tapjob:guidance:read tapjob:account:read',
        };
      },
      clientInformation(): OAuthClientInformationMixed {
        return {
          client_id: 'tapjob-local-synthetic',
        };
      },
      tokens() {
        return savedTokens;
      },
      saveTokens(tokens) {
        savedTokens = tokens;
      },
      redirectToAuthorization(authorizationUrl) {
        capturedAuthUrl = authorizationUrl;
      },
      saveCodeVerifier(codeVerifier) {
        savedVerifier = codeVerifier;
      },
      codeVerifier() {
        return savedVerifier;
      },
    };

    const mcpUrl = new URL(`${origin}/mcp`);
    const sdkTransport1 = new StreamableHTTPClientTransport(mcpUrl, {
      authProvider: sdkAuthProvider,
    });
    const sdkClient1 = new Client({ name: 'sdk-oauth-test', version: '1.0.0' });

    await expect(sdkClient1.connect(sdkTransport1)).rejects.toThrow(UnauthorizedError);
    expect(capturedAuthUrl).toBeDefined();
    if (capturedAuthUrl === undefined) {
      throw new Error('Expected SDK OAuth flow to produce authorization URL');
    }

    // Complete browser authorization + web session CSRF consent for SDK's authorization URL
    const sdkAuthRes = await request(app.getHttpServer())
      .get(`${capturedAuthUrl.pathname}${capturedAuthUrl.search}`)
      .expect(303);
    const sdkResumeId =
      new URL(sdkAuthRes.headers.location ?? '', origin).searchParams.get('resume') ?? '';

    const sdkConsentRes = await session.agent
      .post(`/api/mcp/oauth/consent/${encodeURIComponent(sdkResumeId)}/decision`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, session.csrfToken)
      .send({ decision: 'allow' })
      .expect(200);
    const sdkCallback = new URL(
      z.object({ redirectUrl: z.string() }).parse(sdkConsentRes.body).redirectUrl,
    );
    const sdkCode = sdkCallback.searchParams.get('code') ?? '';
    expect(sdkCode.length).toBeGreaterThan(20);

    // Finish auth with SDK helper -> exchanges code using SDK's PKCE verifier & saves tokens
    await sdkTransport1.finishAuth(sdkCode);
    await sdkTransport1.close();
    expect(savedTokens?.access_token).toBeDefined();
    expect(savedTokens?.refresh_token).toBeDefined();

    // Connect a fresh SDK client with the saved tokens & verify tool call + clean close!
    const sdkTransport2 = new StreamableHTTPClientTransport(mcpUrl, {
      authProvider: sdkAuthProvider,
    });
    const sdkClient2 = new Client({ name: 'sdk-oauth-test', version: '1.0.0' });
    await sdkClient2.connect(sdkTransport2);
    const sdkVerifyRes = await sdkClient2.callTool({
      name: 'tapjob_verify_connection',
      arguments: {},
    });
    expect(sdkVerifyRes.isError).not.toBe(true);
    expect(parseToolJson(sdkVerifyRes)).toMatchObject({
      connected: true,
      authSource: 'mcp_grant',
    });
    await sdkClient2.close();
    await sdkTransport2.close();

    // Status is connected while access token is usable
    const statusActive = await session.agent.get('/api/mcp/connection').expect(200);
    expect(statusActive.body).toMatchObject({
      state: 'connected',
      connected: true,
    });

    // Finding (2): Wait 1.2s -> access expired (1s TTL), refresh STILL valid (4s TTL) -> state MUST be refresh_needed, connected: false!
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 1250));

    const statusRefreshNeeded = await session.agent.get('/api/mcp/connection').expect(200);
    expect(statusRefreshNeeded.body).toMatchObject({
      state: 'refresh_needed',
      connected: false,
      accessExpiresAt: null,
      activeGrantCount: 0,
    });
    expect(
      z.object({ lastVerifiedAt: z.string().nullable() }).parse(statusRefreshNeeded.body)
        .lastVerifiedAt,
    ).not.toBeNull();

    // Rotate refresh token -> restores usable access -> state returns to connected!
    const oldRefresh = savedTokens?.refresh_token ?? '';
    const rotatedRes = await request(app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'refresh_token',
        client_id: 'tapjob-local-synthetic',
        refresh_token: oldRefresh,
        resource: `${origin}/mcp`,
      })
      .expect(200);
    const rotated = OAuthTokensSchema.parse(rotatedRes.body);
    expect(rotated.access_token).not.toBe(savedTokens?.access_token);
    expect(rotated.refresh_token).not.toBe(oldRefresh);

    const statusRefreshed = await session.agent.get('/api/mcp/connection').expect(200);
    expect(statusRefreshed.body).toMatchObject({
      state: 'connected',
      connected: true,
    });

    // Replay the OLD refresh token -> fails AND revokes the rotated grant family!
    await request(app.getHttpServer())
      .post('/oauth/token')
      .type('form')
      .send({
        grant_type: 'refresh_token',
        client_id: 'tapjob-local-synthetic',
        refresh_token: oldRefresh,
        resource: `${origin}/mcp`,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/mcp')
      .set('Authorization', `Bearer ${rotated.access_token}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    const statusAfterReplayRevoke = await session.agent.get('/api/mcp/connection').expect(200);
    expect(statusAfterReplayRevoke.body).toMatchObject({
      state: 'reconnection_required',
      connected: false,
    });

    // RFC 7009 client revocation works cleanly too
    const gRevoke = await authorizeAndExchangeTokens({
      app,
      origin,
      participantSession: session,
    });
    await request(app.getHttpServer())
      .post('/oauth/revoke')
      .type('form')
      .send({
        client_id: gRevoke.clientId,
        token: gRevoke.accessToken,
      })
      .expect(200);

    await request(app.getHttpServer())
      .post('/mcp')
      .set('Authorization', `Bearer ${gRevoke.accessToken}`)
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);
  });

  it('upgrades code-defined guidance automatically in an existing persisted SQLite database without reinstall', async () => {
    // Finding (5): Persisted SQLite regression test proving existing DBs serve latest code-defined guidance!
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-guidance-upgrade-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'persisted.sqlite');

    // Boot 1: codeRevision 1
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-op-g',
          email: 'dana@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      mcp: {
        guidanceDefaults: {
          codeRevision: 1,
          summary: 'Code-defined guidance revision 1.',
          instructions: ['Rule v1: verify prerequisites on server.'],
          outageGuidance: 'Outage rule v1.',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const origin1 = (await app.getUrl()).replace('[::1]', '127.0.0.1');

    const id1 = app.get(IdentityService);
    const op1 = id1.bootstrapOperator({
      googleSub: 'fake-op-g',
      email: 'dana@example.com',
      displayName: 'Dana Whitfield',
    });
    const inv = id1.createInvitation(op1, { label: 'Renee Persisted' });
    const session1 = await signInFakeAccount(
      app,
      origin1,
      {
        googleSub: 'fake-renee-g',
        email: 'renee.g@example.com',
        displayName: 'Renee Calloway',
      },
      inv.rawToken ?? '',
    );
    const tokens1 = await authorizeAndExchangeTokens({
      app,
      origin: origin1,
      participantSession: session1,
    });
    const client1 = await createSyntheticMcpClient(`${origin1}/mcp`, tokens1.accessToken);
    try {
      const res1 = await client1.client.callTool({ name: 'tapjob_get_guidance', arguments: {} });
      expect(
        z.object({ version: z.number(), summary: z.string() }).parse(parseToolJson(res1).guidance),
      ).toEqual({
        version: 1,
        summary: 'Code-defined guidance revision 1.',
      });
    } finally {
      await client1.close();
    }

    await app.close();
    app = undefined;

    // Boot 2 against the EXACT SAME SQLite file with codeRevision 2 -> must automatically serve v2!
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-op-g',
          email: 'dana@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      mcp: {
        guidanceDefaults: {
          codeRevision: 2,
          summary: 'Code-defined guidance revision 2 (upgraded automatically).',
          instructions: ['Rule v2: never rely on stale persisted defaults.'],
          outageGuidance: 'Outage rule v2.',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const origin2 = (await app.getUrl()).replace('[::1]', '127.0.0.1');

    const guidance2 = app.get(McpGuidanceService).getCurrentGuidance();
    expect(guidance2.version).toBe(2);
    expect(guidance2.summary).toBe('Code-defined guidance revision 2 (upgraded automatically).');

    // Fresh MCP client on boot 2 also sees v2 directly (after authorizing on origin2)
    const session2 = await signInFakeAccount(app, origin2, {
      googleSub: 'fake-renee-g',
      email: 'renee.g@example.com',
      displayName: 'Renee Calloway',
    });
    const tokens2 = await authorizeAndExchangeTokens({
      app,
      origin: origin2,
      participantSession: session2,
    });
    const client2 = await createSyntheticMcpClient(`${origin2}/mcp`, tokens2.accessToken);
    try {
      const res2 = await client2.client.callTool({ name: 'tapjob_get_guidance', arguments: {} });
      expect(
        z.object({ version: z.number(), summary: z.string() }).parse(parseToolJson(res2).guidance),
      ).toEqual({
        version: 2,
        summary: 'Code-defined guidance revision 2 (upgraded automatically).',
      });
    } finally {
      await client2.close();
    }

    await app.close();
    app = undefined;

    // Boot 3 against the EXACT SAME SQLite file with an OLDER codeRevision 1 -> must NOT overwrite newer persisted v2!
    app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-op-g',
          email: 'dana@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      mcp: {
        guidanceDefaults: {
          codeRevision: 1,
          summary: 'Stale older code-defined guidance revision 1.',
          instructions: ['Stale rule v1 that must never overwrite v2.'],
          outageGuidance: 'Stale outage rule v1.',
        },
      },
    });
    await app.listen(0, '127.0.0.1');

    const guidance3 = app.get(McpGuidanceService).getCurrentGuidance();
    expect(guidance3.version).toBe(2);
    expect(guidance3.summary).toBe('Code-defined guidance revision 2 (upgraded automatically).');
  });
});
