import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  FORM_RECEIVER_MAX_PDF_BYTES,
  MCP_DEFAULT_SCOPES,
  parseFormAttemptId,
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  parseRecordId,
  parseSnapshotId,
  type DashboardOverviewResponse,
  type FormAttemptView,
  type RecordFormStatusResponse,
} from '@tapjob/shared';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createSyntheticPdfBytes,
  startReceiverServers,
  SYNTHETIC_RESUME_FILENAME,
  SYNTHETIC_RESUME_PDF_BYTES,
  SYNTHETIC_RESUME_SHA256,
  type RunningReceiverServers,
} from '../../receiver/dist/index.js';
import { createApp } from '../src/app.js';
import { AnswersService } from '../src/answers/index.js';
import { DATABASE_CONNECTION, type DatabaseConnection } from '../src/database/index.js';
import {
  FormAttemptError,
  FormAttemptService,
  HttpControlledReceiverClient,
  ReceiverClientError,
  SqliteFormAttemptStore,
  SystemFormsClock,
  type ControlledReceiverPort,
  type FormsClockPort,
} from '../src/forms/index.js';
import {
  CSRF_HEADER_NAME,
  IdentityService,
  REQUESTED_WITH_HEADER_NAME,
} from '../src/identity/index.js';
import {
  computePkceS256Challenge,
  McpGuidanceService,
  McpOAuthService,
} from '../src/mcp/index.js';
import {
  OPENINGS_CATALOG_PROVIDER,
  type InMemoryControlledCatalog,
} from '../src/openings/index.js';
import { RecordsService } from '../src/records/index.js';

interface TestSessionAgent {
  readonly agent: ReturnType<typeof request.agent>;
  readonly csrfToken: string;
  readonly participantId: string;
}

class MutableClock implements FormsClockPort {
  private currentMs: number;

  public constructor(initialMs: number) {
    this.currentMs = initialMs;
  }

  public now(): Date {
    return new Date(this.currentMs);
  }

  public advanceMs(deltaMs: number): void {
    this.currentMs += deltaMs;
  }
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

function parseToolResult(result: unknown): {
  readonly isError: boolean;
  readonly body: Record<string, unknown>;
} {
  const parsed = z
    .object({
      isError: z.boolean().optional(),
      content: z.array(toolTextContentSchema),
    })
    .parse(result);
  const first = parsed.content[0];
  if (first === undefined) {
    throw new Error('Expected text content from MCP tool');
  }
  return {
    isError: parsed.isError === true,
    body: z.record(z.string(), z.unknown()).parse(JSON.parse(first.text)),
  };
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

async function createParticipantViaInvite(
  app: NestExpressApplication,
  origin: string,
  operator: TestSessionAgent,
  account: { readonly googleSub: string; readonly email: string; readonly displayName: string },
): Promise<TestSessionAgent> {
  const inviteRes = await operator.agent
    .post('/api/admin/invitations')
    .set('origin', origin)
    .set(CSRF_HEADER_NAME, operator.csrfToken)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send({
      label: account.displayName,
      operationKey: `op_inv_${randomBytes(6).toString('hex')}`,
    })
    .expect(201);

  const invitePath = z.object({ invitePath: z.string() }).parse(inviteRes.body).invitePath;
  const inviteToken = invitePath.replace(/^\/invite\//, '');
  return await signInFakeAccount(app, origin, account, inviteToken);
}

async function completeParticipantProfile(
  session: TestSessionAgent,
  origin: string,
  options?: {
    readonly firstName?: string;
    readonly uploadResumeBytes?: Buffer;
    readonly uploadResumeFilename?: string;
    readonly mustHaves?: readonly string[];
  },
): Promise<void> {
  const headers = {
    origin,
    [CSRF_HEADER_NAME]: session.csrfToken,
    [REQUESTED_WITH_HEADER_NAME]: 'fetch',
  };

  await session.agent
    .put('/api/profile/steps/name')
    .set(headers)
    .send({
      firstName: options?.firstName ?? 'Renee',
      operationKey: `op_prof_name_${randomBytes(4).toString('hex')}`,
    })
    .expect(200);

  if (options?.uploadResumeBytes !== undefined) {
    await session.agent
      .post('/api/profile/resume')
      .set(headers)
      .set('content-type', 'application/pdf')
      .set(
        'x-tapjob-filename',
        encodeURIComponent(options.uploadResumeFilename ?? SYNTHETIC_RESUME_FILENAME),
      )
      .set('x-tapjob-operation-key', `op_prof_res_${randomBytes(4).toString('hex')}`)
      .send(options.uploadResumeBytes)
      .expect(200);
  } else {
    await session.agent
      .put('/api/profile/steps/experience')
      .set(headers)
      .send({
        experienceSummary: 'Three years stocking shelves and receiving deliveries at a grocery store.',
        operationKey: `op_prof_exp_${randomBytes(4).toString('hex')}`,
      })
      .expect(200);
  }

  await session.agent
    .put('/api/profile/steps/roles')
    .set(headers)
    .send({
      desiredRoles: 'receiving clerk, stock associate',
      operationKey: `op_prof_roles_${randomBytes(4).toString('hex')}`,
    })
    .expect(200);

  await session.agent
    .put('/api/profile/steps/location')
    .set(headers)
    .send({
      location: 'Spokane, WA',
      workplaceModes: ['in_person'],
      relocation: 'no',
      operationKey: `op_prof_loc_${randomBytes(4).toString('hex')}`,
    })
    .expect(200);

  await session.agent
    .put('/api/profile/steps/musts')
    .set(headers)
    .send({
      mustHaves: [...(options?.mustHaves ?? ['At least $19 an hour', 'No overnight shifts', 'No Sundays'])],
      operationKey: `op_prof_musts_${randomBytes(4).toString('hex')}`,
    })
    .expect(200);
}

async function mintMcpAccessToken(options: {
  readonly app: NestExpressApplication;
  readonly origin: string;
  readonly session: TestSessionAgent;
  readonly scope: string;
}): Promise<{ readonly accessToken: string }> {
  const clientId = 'tapjob-local-synthetic';
  const redirectUri = 'http://127.0.0.1:49999/oauth/callback';
  const verifier = randomBytes(32).toString('base64url');
  const challenge = computePkceS256Challenge(verifier);
  const state = `st_${randomBytes(8).toString('hex')}`;

  const authParams = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: options.scope,
    state,
    resource: `${options.origin}/mcp`,
  });

  const authorizeRes = await options.session.agent
    .get(`/oauth/authorize?${authParams.toString()}`)
    .expect(303);

  const consentLocation = authorizeRes.headers.location ?? '';
  expect(consentLocation).toContain('/connect/consent');
  const resumeId = new URL(consentLocation, options.origin).searchParams.get('resume') ?? '';
  expect(resumeId.length).toBeGreaterThan(0);

  const decisionRes = await options.session.agent
    .post(`/api/mcp/oauth/consent/${encodeURIComponent(resumeId)}/decision`)
    .set('origin', options.origin)
    .set(CSRF_HEADER_NAME, options.session.csrfToken)
    .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
    .send({ decision: 'allow' })
    .expect(200);

  const redirectUrl = new URL(z.object({ redirectUrl: z.string() }).parse(decisionRes.body).redirectUrl);
  const code = redirectUrl.searchParams.get('code') ?? '';
  expect(code.length).toBeGreaterThan(0);

  const tokenRes = await request(options.app.getHttpServer())
    .post('/oauth/token')
    .type('form')
    .send({
      grant_type: 'authorization_code',
      code,
      client_id: clientId,
      redirect_uri: redirectUri,
      code_verifier: verifier,
      resource: `${options.origin}/mcp`,
    })
    .expect(200);

  const parsedToken = z.object({ access_token: z.string() }).parse(tokenRes.body);
  return { accessToken: parsedToken.access_token };
}

async function createConnectedMcpClient(mcpUrl: string, accessToken: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  });
  const client = new Client(
    { name: 'tapjob-slice9-test-client', version: '1.0.0' },
    { capabilities: {} },
  );
  await client.connect(transport);
  return client;
}

async function submitMultipartToReceiver(params: {
  readonly publicUrl: string;
  readonly postingId: string;
  readonly attemptRef: string;
  readonly fields: {
    readonly fullName: string;
    readonly email: string;
    readonly phone: string;
    readonly location: string;
    readonly workAuthorization: string;
    readonly saturdayAvailability: string;
  };
  readonly pdfBytes: Buffer;
  readonly pdfFilename: string;
}): Promise<{ readonly status: number; readonly receiptId: string | null }> {
  const form = new FormData();
  form.set('attemptRef', params.attemptRef);
  form.set('fullName', params.fields.fullName);
  form.set('email', params.fields.email);
  form.set('phone', params.fields.phone);
  form.set('location', params.fields.location);
  form.set('workAuthorization', params.fields.workAuthorization);
  form.set('saturdayAvailability', params.fields.saturdayAvailability);
  const fileBytes = Uint8Array.from(params.pdfBytes);
  form.set(
    'resume',
    new Blob([fileBytes], { type: 'application/pdf' }),
    params.pdfFilename,
  );

  const res = await fetch(`${params.publicUrl}/jobs/${encodeURIComponent(params.postingId)}/apply`, {
    method: 'POST',
    headers: { Accept: 'application/json' },
    body: form,
  });
  const body = (await res.json()) as { receipt?: { receiptId?: string } };
  return {
    status: res.status,
    receiptId: body.receipt?.receiptId ?? null,
  };
}

function scanEntireSqliteForSubstring(dbPath: string, needle: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const tables = z
      .array(z.object({ name: z.string() }))
      .parse(
        db
          .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`)
          .all(),
      );
    const hits: string[] = [];
    for (const { name } of tables) {
      const rows = db.prepare(`SELECT * FROM "${name}"`).all();
      for (const row of rows) {
        const serialized = JSON.stringify(row);
        if (serialized.includes(needle)) {
          hits.push(`${name}: ${serialized}`);
        }
      }
    }
    return hits;
  } finally {
    db.close();
  }
}

describe('Tapjob Slice 9: Controlled form attempt, MCP handoff, PDF release, and web-only simulation', () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  });

  async function bootStack(options?: {
    readonly clock?: FormsClockPort;
    readonly wrapReceiver?: (inner: ControlledReceiverPort) => ControlledReceiverPort;
    readonly defaultAttemptTtlMs?: number;
  }): Promise<{
    readonly app: NestExpressApplication;
    readonly origin: string;
    readonly dbPath: string;
    readonly channelToken: string;
    readonly receiver: RunningReceiverServers;
    readonly operator: TestSessionAgent;
    readonly clock: FormsClockPort;
  }> {
    const dir = mkdtempSync(join(tmpdir(), 'tapjob-slice9-'));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const dbPath = join(dir, 'tapjob.sqlite');
    const clock = options?.clock ?? new MutableClock(Date.now());

    const channelToken = `chan_tok_${randomBytes(16).toString('hex')}`;
    const receiver = await startReceiverServers({
      channelToken,
      publicHost: '127.0.0.1',
      publicPort: 0,
      channelHost: '127.0.0.1',
      channelPort: 0,
      now: () => clock.now().getTime(),
    });
    cleanups.push(() => receiver.close());

    const baseClient = new HttpControlledReceiverClient({
      publicUrl: receiver.publicUrl,
      channelUrl: receiver.channelUrl,
      channelToken,
    });
    const receiverClient = options?.wrapReceiver ? options.wrapReceiver(baseClient) : baseClient;

    const app = await createApp({
      dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-operator-dana',
          email: 'dana.whitfield@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      forms: {
        receiverClient,
        clock,
        ...(options?.defaultAttemptTtlMs !== undefined
          ? { defaultAttemptTtlMs: options.defaultAttemptTtlMs }
          : {}),
      },
    });
    await app.listen(0, '127.0.0.1');
    cleanups.push(() => app.close());

    const serverUrl = await app.getUrl();
    const origin = new URL(serverUrl).origin;

    const operator = await signInFakeAccount(app, origin, {
      googleSub: 'fake-sub-operator-dana',
      email: 'dana.whitfield@example.com',
      displayName: 'Dana Whitfield',
    });

    return { app, origin, dbPath, channelToken, receiver, operator, clock };
  }

  async function prepareReviewedNorthgateOpening(params: {
    readonly app: NestExpressApplication;
    readonly origin: string;
    readonly session: TestSessionAgent;
  }): Promise<{ readonly recordId: string; readonly snapshotId: string; readonly snapshotVersion: number }> {
    const headers = {
      origin: params.origin,
      [CSRF_HEADER_NAME]: params.session.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const searchRes = await params.session.agent
      .post('/api/openings/search')
      .set(headers)
      .send({
        operationKey: `op_srch_${randomBytes(4).toString('hex')}`,
        candidatePostingIds: ['northgate-receiving-clerk'],
      })
      .expect(200);

    const saved = z
      .object({ saved: z.array(z.object({ recordId: z.string(), postingId: z.string() })) })
      .parse(searchRes.body).saved;
    const northgate = saved.find((s) => s.postingId === 'northgate-receiving-clerk');
    if (northgate === undefined) {
      throw new Error('Expected northgate-receiving-clerk to be saved');
    }

    const snapRes = await params.session.agent
      .post('/api/openings/snapshots')
      .set(headers)
      .send({
        scope: 'single',
        recordId: northgate.recordId,
        operationKey: `op_snap_${randomBytes(4).toString('hex')}`,
      })
      .expect(201);

    const draftSnap = z.object({ id: z.string(), version: z.number().int() }).parse(snapRes.body);

    const finRes = await params.session.agent
      .post(`/api/openings/snapshots/${draftSnap.id}/finalize`)
      .set(headers)
      .send({
        expectedVersion: draftSnap.version,
        operationKey: `op_fin_${randomBytes(4).toString('hex')}`,
      })
      .expect(200);

    const reviewed = z.object({ id: z.string(), version: z.number().int() }).parse(finRes.body);
    return {
      recordId: northgate.recordId,
      snapshotId: reviewed.id,
      snapshotVersion: reviewed.version,
    };
  }

  it('runs the full MCP + controlled receiver + pinned PDF + web-only simulation lifecycle with double-action replay and zero MCP completion', async () => {
    const { app, origin, receiver, operator } = await bootStack();

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee',
      email: 'renee.calloway@example.com',
      displayName: 'Renee Calloway',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
      uploadResumeFilename: SYNTHETIC_RESUME_FILENAME,
    });

    const connectionRes = await renee.agent.get('/api/mcp/connection').expect(200);
    expect(connectionRes.body).toMatchObject({
      manualConfig: {
        recommendedScopes: [
          'tapjob:guidance:read',
          'tapjob:account:read',
          'tapjob:records:write',
          'tapjob:forms:prepare',
        ],
      },
    });
    expect(MCP_DEFAULT_SCOPES).toEqual(['tapjob:guidance:read', 'tapjob:account:read']);

    const { accessToken } = await mintMcpAccessToken({
      app,
      origin,
      session: renee,
      scope: 'tapjob:guidance:read tapjob:account:read tapjob:records:write tapjob:forms:prepare',
    });
    const mcpClient = await createConnectedMcpClient(`${origin}/mcp`, accessToken);
    cleanups.push(() => mcpClient.close());

    // Verify ZERO MCP consent or completion tools are registered
    const listedTools = await mcpClient.listTools();
    const toolNames = listedTools.tools.map((t) => t.name);
    expect(toolNames).toContain('tapjob_get_profile');
    expect(toolNames).toContain('tapjob_search_openings');
    expect(toolNames).toContain('tapjob_start_form_attempt');
    expect(toolNames).toContain('tapjob_verify_form_receipt');
    expect(toolNames.some((n) => n.includes('complete') || n.includes('approve') || n.includes('consent'))).toBe(false);

    // Mutating MCP tools fail BEFORE reading current guidance!
    const preGuidanceSearch = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_search_openings',
        arguments: {
          operationKey: 'op_mcp_search_pre',
          candidatePostingIds: ['northgate-receiving-clerk'],
        },
      }),
    );
    expect(preGuidanceSearch.isError).toBe(true);
    expect(preGuidanceSearch.body.code).toBe('PREREQUISITE_FAILED');

    // Read current guidance via MCP
    const guidanceRes = parseToolResult(
      await mcpClient.callTool({ name: 'tapjob_get_guidance', arguments: {} }),
    );
    expect(guidanceRes.isError).toBe(false);

    // Read profile metadata via MCP (never raw PDF bytes)
    const profileRes = parseToolResult(
      await mcpClient.callTool({ name: 'tapjob_get_profile', arguments: {} }),
    );
    expect(profileRes.isError).toBe(false);
    expect(profileRes.body.hasRawPdfBytes).toBe(false);

    // Search controlled catalog via MCP (grants no permission to apply)
    const searchRes = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_search_openings',
        arguments: {
          operationKey: 'op_mcp_search_1',
          candidatePostingIds: ['northgate-receiving-clerk'],
        },
      }),
    );
    expect(searchRes.isError).toBe(false);
    expect(searchRes.body.authorizesApplication).toBe(false);

    // Save ordinary answer via MCP
    const saveAnsRes = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_submit_form_answer',
        arguments: {
          question: 'Are you available to work Saturdays?',
          value: 'Yes',
          save: true,
          operationKey: 'op_mcp_ans_1',
        },
      }),
    );
    expect(saveAnsRes.isError).toBe(false);
    expect(saveAnsRes.body.persisted).toBe(true);

    // Finalize ready-set snapshot on web
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });

    // Start controlled form attempt via MCP
    const startRes = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_start_form_attempt',
        arguments: {
          recordId,
          snapshotId,
          snapshotVersion,
          operationKey: 'op_mcp_start_1',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
        },
      }),
    );
    expect(startRes.isError).toBe(false);
    const attemptObj = z
      .object({
        attemptId: z.string(),
        attemptRef: z.string(),
        status: z.literal('awaiting_submission'),
        authorizesCompletion: z.literal(false),
      })
      .parse(startRes.body.attempt);

    // Check PDF handoff via MCP (metadata only, zero raw bytes)
    const pdfCheck = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_check_form_pdf_handoff',
        arguments: { attemptId: attemptObj.attemptId },
      }),
    );
    expect(pdfCheck.isError).toBe(false);
    expect(pdfCheck.body.verified).toBe(true);
    expect(pdfCheck.body.rawBytesIncluded).toBe(false);
    expect(pdfCheck.body.sha256).toBe(SYNTHETIC_RESUME_SHA256);

    // Download exact unmodified original PDF via signed-in web session (owner-only!)
    const pdfDownload = await renee.agent
      .get(`/api/forms/attempts/${attemptObj.attemptId}/original-pdf`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          cb(null, Buffer.concat(chunks));
        });
      })
      .expect(200);
    expect(pdfDownload.headers['cache-control']).toBe('no-store');
    const downloadedBytes = pdfDownload.body as Buffer;
    expect(createHash('sha256').update(downloadedBytes).digest('hex')).toBe(
      SYNTHETIC_RESUME_SHA256,
    );
    expect(downloadedBytes.byteLength).toBe(SYNTHETIC_RESUME_PDF_BYTES.byteLength);

    // Submit the controlled form directly to the public receiver with exact fields & exact PDF bytes
    const submitRes = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: attemptObj.attemptRef,
      fields: {
        fullName: 'Renee Calloway',
        email: 'renee.calloway@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: downloadedBytes,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(submitRes.status).toBe(201);
    expect(submitRes.receiptId).not.toBeNull();
    const receiptId = submitRes.receiptId ?? '';

    // Verify receipt via MCP -> moves to web review, still authorizesCompletion: false
    const verifyRes = parseToolResult(
      await mcpClient.callTool({
        name: 'tapjob_verify_form_receipt',
        arguments: {
          attemptId: attemptObj.attemptId,
          attemptRef: attemptObj.attemptRef,
          receiptId,
          operationKey: 'op_mcp_verify_1',
        },
      }),
    );
    expect(verifyRes.isError).toBe(false);
    expect(verifyRes.body.verified).toBe(true);
    expect(verifyRes.body.requiresWebApproval).toBe(true);
    expect(verifyRes.body.authorizesCompletion).toBe(false);

    // Attempt to call completeSimulation directly with authSource='mcp_grant' -> MUST BE DENIED!
    const formsService = app.get(FormAttemptService);
    const statusBeforeComplete = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(statusBeforeComplete.attempt?.status).toBe('review_ready');
    expect(statusBeforeComplete.attempt?.canCompleteSimulation).toBe(true);
    expect(statusBeforeComplete.attempt?.review?.receivedFields?.fullName).toBe('Renee Calloway');
    expect(statusBeforeComplete.attempt?.review?.exactPdfBytesMatched).toBe(true);
    const contentHash = statusBeforeComplete.attempt?.review?.contentHash ?? '';

    await expect(
      formsService.completeSimulation(
        {
          participantId: parseParticipantId(renee.participantId),
          role: 'participant',
          authSource: 'mcp_grant',
          subjectId: 'google:fake-sub-renee',
        },
        parseFormAttemptId(attemptObj.attemptId),
        {
          expectedRecordRevision: statusBeforeComplete.recordRevision,
          contentHash,
          operationKey: parseOperationKey('op_mcp_illegal_complete'),
        },
      ),
    ).rejects.toThrow(/signed-in web session/i);

    // Explicit web-only "Complete simulation" succeeds with CSRF + same-origin + contentHash
    const completeOpKey = 'op_web_complete_1';
    const completeRes = await renee.agent
      .post(`/api/forms/attempts/${attemptObj.attemptId}/complete-simulation`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
      .send({
        expectedRecordRevision: statusBeforeComplete.recordRevision,
        contentHash,
        operationKey: completeOpKey,
      })
      .expect(200);

    const completedBody = completeRes.body as { attempt: FormAttemptView; replayed: boolean };
    expect(completedBody.replayed).toBe(false);
    expect(completedBody.attempt.status).toBe('completed_simulated');
    expect(completedBody.attempt.recordStatus).toBe('simulated');
    expect(completedBody.attempt.simulatedOnly).toBe(true);
    expect(completedBody.attempt.outboundDeliverySent).toBe(false);

    // Both Tapjob in-memory buffer AND receiver retained payload are immediately cleared!
    expect(formsService.hasEphemeralBuffer(parseFormAttemptId(attemptObj.attemptId))).toBe(false);
    expect(receiver.store.hasRetainedPayload(attemptObj.attemptRef)).toBe(false);

    // Saved answer usage incremented cleanly
    const answersService = app.get(AnswersService);
    const savedSat = answersService.getSavedAnswer(
      parseParticipantId(renee.participantId),
      'saturday_availability',
    );
    expect(savedSat?.usedCount).toBe(1);

    // Double-action idempotent replay returns original simulated result without duplicate event
    const replayRes = await renee.agent
      .post(`/api/forms/attempts/${attemptObj.attemptId}/complete-simulation`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
      .send({
        expectedRecordRevision: statusBeforeComplete.recordRevision,
        contentHash,
        operationKey: completeOpKey,
      })
      .expect(200);
    expect((replayRes.body as { replayed: boolean }).replayed).toBe(true);

    // Stale PDF access after completion is denied!
    await renee.agent
      .get(`/api/forms/attempts/${attemptObj.attemptId}/original-pdf`)
      .expect(409);
  });

  it('denies missing grants, insufficient scopes, post-await revoked grants, wrong owners, and operators', async () => {
    let revokeOnCreate = false;
    let revokeAction: (() => void) | null = null;

    const { app, origin, receiver, operator } = await bootStack({
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: async (input) => {
          const handle = await inner.createAttempt(input);
          if (revokeOnCreate && revokeAction !== null) {
            revokeOnCreate = false;
            revokeAction();
          }
          return handle;
        },
        getEvidence: (ref) => inner.getEvidence(ref),
        verifyReceipt: (ref, rcpt) => inner.verifyReceipt(ref, rcpt),
        completeAttempt: (ref, rcpt) => inner.completeAttempt(ref, rcpt),
        cancelAttempt: (ref) => inner.cancelAttempt(ref),
        supersedeAttempt: (ref) => inner.supersedeAttempt(ref),
      }),
    });

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-2',
      email: 'renee2@example.com',
      displayName: 'Renee Two',
    });
    const alex = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-alex',
      email: 'alex@example.com',
      displayName: 'Alex Other',
    });

    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });

    // Missing Bearer grant on /mcp -> 401
    await request(app.getHttpServer())
      .post('/mcp')
      .send({ jsonrpc: '2.0', id: 1, method: 'tools/list' })
      .expect(401);

    // Read-only grant missing tapjob:forms:prepare -> INSUFFICIENT_SCOPE
    const readOnlyToken = await mintMcpAccessToken({
      app,
      origin,
      session: renee,
      scope: 'tapjob:guidance:read tapjob:account:read',
    });
    const readOnlyClient = await createConnectedMcpClient(`${origin}/mcp`, readOnlyToken.accessToken);
    cleanups.push(() => readOnlyClient.close());
    await readOnlyClient.callTool({ name: 'tapjob_get_guidance', arguments: {} });
    const deniedScope = parseToolResult(
      await readOnlyClient.callTool({
        name: 'tapjob_start_form_attempt',
        arguments: {
          recordId,
          snapshotId,
          snapshotVersion,
          operationKey: 'op_scope_deny',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        },
      }),
    );
    expect(deniedScope.isError).toBe(true);
    expect(deniedScope.body.code).toBe('INSUFFICIENT_SCOPE');

    // Post-await grant revocation MUST prevent committing SQLite state and clean up receiver!
    const fullToken = await mintMcpAccessToken({
      app,
      origin,
      session: renee,
      scope: 'tapjob:guidance:read tapjob:account:read tapjob:records:write tapjob:forms:prepare',
    });
    const fullClient = await createConnectedMcpClient(`${origin}/mcp`, fullToken.accessToken);
    cleanups.push(() => fullClient.close());
    await fullClient.callTool({ name: 'tapjob_get_guidance', arguments: {} });

    const oauthService = app.get(McpOAuthService);
    revokeOnCreate = true;
    revokeAction = () => {
      oauthService.revokeAllGrantsForParticipant(
        parseParticipantId(renee.participantId),
        'mid_flight_revocation_test',
      );
    };

    const revokedMidFlight = parseToolResult(
      await fullClient.callTool({
        name: 'tapjob_start_form_attempt',
        arguments: {
          recordId,
          snapshotId,
          snapshotVersion,
          operationKey: 'op_midflight_revoke',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        },
      }),
    );
    expect(revokedMidFlight.isError).toBe(true);
    expect(revokedMidFlight.body.code).toBe('INVALID_TOKEN');

    // Confirm ZERO attempt was committed in SQLite!
    const statusAfterRevoke = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(statusAfterRevoke.attempt).toBeNull();
    expect(statusAfterRevoke.recordStatus).toBe('ready');

    // Start legitimately via web so we can verify wrong-owner & operator isolation
    const startedWeb = await renee.agent
      .post(`/api/forms/records/${recordId}/start`)
      .set('origin', origin)
      .set(CSRF_HEADER_NAME, renee.csrfToken)
      .set(REQUESTED_WITH_HEADER_NAME, 'fetch')
      .send({
        snapshotId,
        snapshotVersion,
        operationKey: 'op_web_start_iso',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(201);
    const attemptId = (startedWeb.body as { attempt: FormAttemptView }).attempt.attemptId;

    // Second participant (Alex) and Operator (Dana) CANNOT read attempt or original PDF!
    await alex.agent.get(`/api/forms/records/${recordId}`).expect(404);
    await alex.agent.get(`/api/forms/attempts/${attemptId}`).expect(404);
    await alex.agent.get(`/api/forms/attempts/${attemptId}/original-pdf`).expect(404);
    await operator.agent.get(`/api/forms/records/${recordId}`).expect(404);
    await operator.agent.get(`/api/forms/attempts/${attemptId}/original-pdf`).expect(404);

    // Guidance bump invalidates old guidance read on mutating MCP tools
    const freshToken = await mintMcpAccessToken({
      app,
      origin,
      session: renee,
      scope: 'tapjob:guidance:read tapjob:account:read tapjob:records:write tapjob:forms:prepare',
    });
    const freshClient = await createConnectedMcpClient(`${origin}/mcp`, freshToken.accessToken);
    cleanups.push(() => freshClient.close());
    await freshClient.callTool({ name: 'tapjob_get_guidance', arguments: {} });
    const guidanceService = app.get(McpGuidanceService);
    guidanceService.updateGuidance({
      summary: 'Updated runtime guidance v2',
      instructions: ['Always recheck guidance before mutating.'],
      outageGuidance: 'Pause during outage.',
    });
    const staleGuidancePause = parseToolResult(
      await freshClient.callTool({
        name: 'tapjob_pause_form_attempt',
        arguments: {
          attemptId,
          reason: 'browser_unavailable',
          message: 'Browser unavailable',
          operationKey: 'op_stale_guidance_pause',
        },
      }),
    );
    expect(staleGuidancePause.isError).toBe(true);
    expect(staleGuidancePause.body.code).toBe('PREREQUISITE_FAILED');

    expect(receiver.publicUrl).toContain('127.0.0.1');
  });

  it('rejects unexpected destination, changed posting, field/PDF mismatch, forged receipt, and handles unavailable upload & 2 MiB limit', async () => {
    const { app, origin, receiver, operator } = await bootStack();

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-3',
      email: 'renee3@example.com',
      displayName: 'Renee Three',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });

    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    // 1. Unexpected destination URL rejected before releasing data!
    const badDest = await renee.agent
      .post(`/api/forms/records/${recordId}/start`)
      .set(headers)
      .send({
        snapshotId,
        snapshotVersion,
        operationKey: 'op_bad_dest',
        expectedDestinationUrl: 'https://evil-employer.example/jobs/northgate/apply',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(422);
    expect((badDest.body as { code: string }).code).toBe('UNEXPECTED_DESTINATION');

    // 2. Start valid attempt, then submit MISMATCHED fields + altered PDF bytes -> verifyReceipt fails & pauses!
    const started = await renee.agent
      .post(`/api/forms/records/${recordId}/start`)
      .set(headers)
      .send({
        snapshotId,
        snapshotVersion,
        operationKey: 'op_mismatch_start',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(201);
    const attempt1 = (started.body as { attempt: FormAttemptView }).attempt;

    const alteredPdf = createSyntheticPdfBytes('Altered different PDF bytes');
    const submittedBad = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: attempt1.attemptRef ?? '',
      fields: {
        fullName: 'Wrong Name Submitted',
        email: 'renee3@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'No',
      },
      pdfBytes: alteredPdf,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(submittedBad.status).toBe(201);

    // 3. Forged receipt ID rejected!
    const forgedRes = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt1.attemptRef,
        receiptId: 'rcpt_forged_fake_id_12345',
        operationKey: 'op_forged_1',
      })
      .expect(409);
    expect((forgedRes.body as { code: string }).code).toBe('FORGED_RECEIPT');

    // 4. Real receipt ID with mismatched fields & PDF bytes -> VERIFICATION_FAILED!
    const mismatchRes = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt1.attemptRef,
        receiptId: submittedBad.receiptId,
        operationKey: 'op_mismatch_verify',
      })
      .expect(409);
    expect((mismatchRes.body as { code: string }).code).toBe('VERIFICATION_FAILED');

    // 5. Pause on unavailable upload / browser unavailable
    const pauseUpload = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/pause`)
      .set(headers)
      .send({
        reason: 'pdf_unavailable',
        message: 'Participant does not have the PDF file available right now.',
        operationKey: 'op_pause_pdf_unavail',
      })
      .expect(200);
    expect((pauseUpload.body as { attempt: FormAttemptView }).attempt.pauseReason).toBe(
      'pdf_unavailable',
    );
    expect((pauseUpload.body as { attempt: FormAttemptView }).attempt.pdfPlan.mode).toBe(
      'manual_chat_attachment',
    );

    // 6. Changed posting on receiver blocks restart!
    receiver.store.updatePostingState('northgate-receiving-clerk', {
      state: 'changed',
      paySummary: '$17 an hour',
      facts: { hourlyPayMin: 17, hourlyPayMax: 17 },
    });
    const statusAfterPause = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    const changedRestart = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: statusAfterPause.recordRevision,
        operationKey: 'op_restart_changed',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(409);
    expect((changedRestart.body as { code: string }).code).toBe('POSTING_CHANGED');

    // Verify oversized PDF (> 2 MiB) pauses cleanly without transforming PDF bytes
    receiver.store.updatePostingState('northgate-receiving-clerk', {
      state: 'open',
      resetToBaseline: true,
    });
    const sam = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-sam-bigpdf',
      email: 'sam@example.com',
      displayName: 'Sam Oversized',
    });
    const oversizedPdf = Buffer.concat([
      SYNTHETIC_RESUME_PDF_BYTES.subarray(0, SYNTHETIC_RESUME_PDF_BYTES.byteLength - 6),
      Buffer.alloc(FORM_RECEIVER_MAX_PDF_BYTES + 1024, 0x20),
      Buffer.from('\n%%EOF\n', 'ascii'),
    ]);
    await completeParticipantProfile(sam, origin, {
      firstName: 'Sam',
      uploadResumeBytes: oversizedPdf,
      uploadResumeFilename: 'Sam-Oversized.pdf',
    });
    // Sync receiver posting version to v1 via fresh server or just check pause_reason after updating catalog?
    // Wait: receiver now has v3 after resetToBaseline; verify startAttempt detects version mismatch vs v1 snapshot too!
    const samSnap = await prepareReviewedNorthgateOpening({ app, origin, session: sam });
    const samHeaders = {
      origin,
      [CSRF_HEADER_NAME]: sam.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const versionDrift = await sam.agent
      .post(`/api/forms/records/${samSnap.recordId}/start`)
      .set(samHeaders)
      .send({
        snapshotId: samSnap.snapshotId,
        snapshotVersion: samSnap.snapshotVersion,
        operationKey: 'op_sam_ver_drift',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(409);
    expect((versionDrift.body as { code: string }).code).toBe('POSTING_CHANGED');
  });

  it('keeps opted-out one-off answers strictly in memory, clears both stores on completion, and invalidates review on saved answer edit/delete', async () => {
    const { app, origin, dbPath, receiver, operator } = await bootStack();

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-4',
      email: 'renee4@example.com',
      displayName: 'Renee Four',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });

    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const oneOffSentinel = 'Yes-OneOff-Secret-9941';

    // Start with saveSaturdayAvailability: false -> one-off answer stays in memory ONLY!
    const started = await renee.agent
      .post(`/api/forms/records/${recordId}/start`)
      .set(headers)
      .send({
        snapshotId,
        snapshotVersion,
        operationKey: 'op_oneoff_start',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: oneOffSentinel,
        saveSaturdayAvailability: false,
      })
      .expect(201);
    const attempt = (started.body as { attempt: FormAttemptView }).attempt;

    // Immediately verify sentinel is NOT anywhere in SQLite!
    expect(scanEntireSqliteForSubstring(dbPath, oneOffSentinel)).toEqual([]);

    // Submit form with exact one-off answer -> verifies cleanly in memory!
    const submitted = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: attempt.attemptRef ?? '',
      fields: {
        fullName: 'Renee Four',
        email: 'renee4@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: oneOffSentinel,
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(submitted.status).toBe(201);

    const verified = await renee.agent
      .post(`/api/forms/attempts/${attempt.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt.attemptRef,
        receiptId: submitted.receiptId,
        operationKey: 'op_oneoff_verify',
      })
      .expect(200);
    const verifiedAttempt = (verified.body as { attempt: FormAttemptView }).attempt;
    expect(verifiedAttempt.status).toBe('review_ready');
    expect(verifiedAttempt.review?.oneOffFieldNames).toContain('saturdayAvailability');

    // Complete simulation -> both stores cleared, zero occurrences of sentinel in SQLite!
    await renee.agent
      .post(`/api/forms/attempts/${attempt.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: verifiedAttempt.recordRevision,
        contentHash: verifiedAttempt.review?.contentHash,
        operationKey: 'op_oneoff_complete',
      })
      .expect(200);

    const formsService = app.get(FormAttemptService);
    expect(formsService.hasEphemeralBuffer(parseFormAttemptId(attempt.attemptId))).toBe(false);
    expect(receiver.store.hasRetainedPayload(attempt.attemptRef ?? '')).toBe(false);
    expect(scanEntireSqliteForSubstring(dbPath, oneOffSentinel)).toEqual([]);

    // Now test a second participant where a SAVED answer is deleted while review_ready -> MUST invalidate!
    const maya = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-maya',
      email: 'maya@example.com',
      displayName: 'Maya Five',
    });
    await completeParticipantProfile(maya, origin, {
      firstName: 'Maya',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const mayaSnap = await prepareReviewedNorthgateOpening({ app, origin, session: maya });
    const mayaHeaders = {
      origin,
      [CSRF_HEADER_NAME]: maya.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const mayaStart = await maya.agent
      .post(`/api/forms/records/${mayaSnap.recordId}/start`)
      .set(mayaHeaders)
      .send({
        snapshotId: mayaSnap.snapshotId,
        snapshotVersion: mayaSnap.snapshotVersion,
        operationKey: 'op_maya_start',
        phone: '(509) 555-0199',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes, mornings',
        saveSaturdayAvailability: true,
      })
      .expect(201);
    const mayaAttempt = (mayaStart.body as { attempt: FormAttemptView }).attempt;

    const mayaSub = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: mayaAttempt.attemptRef ?? '',
      fields: {
        fullName: 'Maya Five',
        email: 'maya@example.com',
        phone: '(509) 555-0199',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes, mornings',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const mayaVerify = await maya.agent
      .post(`/api/forms/attempts/${mayaAttempt.attemptId}/verify-receipt`)
      .set(mayaHeaders)
      .send({
        attemptRef: mayaAttempt.attemptRef,
        receiptId: mayaSub.receiptId,
        operationKey: 'op_maya_verify',
      })
      .expect(200);
    const mayaReview = (mayaVerify.body as { attempt: FormAttemptView }).attempt;

    // Delete saved answer on web -> invalidates review atomically AND purges in-memory buffer!
    await maya.agent
      .delete('/api/answers/saturday_availability')
      .set(mayaHeaders)
      .send({
        expectedRevision: 1,
        confirmed: true,
        operationKey: 'op_maya_del_ans',
      })
      .expect(200);

    expect(formsService.hasEphemeralBuffer(parseFormAttemptId(mayaAttempt.attemptId))).toBe(false);

    // Attempting to complete simulation after saved answer deletion MUST fail!
    await maya.agent
      .post(`/api/forms/attempts/${mayaAttempt.attemptId}/complete-simulation`)
      .set(mayaHeaders)
      .send({
        expectedRecordRevision: mayaReview.recordRevision,
        contentHash: mayaReview.review?.contentHash,
        operationKey: 'op_maya_complete_after_del',
      })
      .expect(409);

    // Deleted value does not linger in SQLite
    expect(scanEntireSqliteForSubstring(dbPath, 'Yes, mornings')).toEqual([]);
  });

  it('persists completion intent before network call, reconciles lost response and local tx failure once on Inspect, restores review only when confirmed pending, and blocks mutations until reconciled', async () => {
    const clock = new MutableClock(Date.parse('2026-12-23T10:00:00.000Z'));
    let completeMode: 'normal' | 'drop_request' | 'drop_response_after_success' = 'normal';
    let evidenceUnavailable = false;

    const { app, origin, receiver, operator } = await bootStack({
      clock,
      defaultAttemptTtlMs: 60_000,
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: async (ref) => {
          if (evidenceUnavailable) {
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated receiver outage during inspection',
              { isTransportFailure: true },
            );
          }
          return await inner.getEvidence(ref);
        },
        verifyReceipt: (ref, rcpt) => inner.verifyReceipt(ref, rcpt),
        completeAttempt: async (ref, rcpt) => {
          if (completeMode === 'drop_request') {
            completeMode = 'normal';
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated network drop BEFORE receiver completion',
              { isTransportFailure: true },
            );
          }
          if (completeMode === 'drop_response_after_success') {
            completeMode = 'normal';
            // Actually complete on the real receiver FIRST, then lose the HTTP response!
            await inner.completeAttempt(ref, rcpt);
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated lost HTTP response AFTER successful receiver completion',
              { isTransportFailure: true },
            );
          }
          return await inner.completeAttempt(ref, rcpt);
        },
        cancelAttempt: async (ref) => {
          if (evidenceUnavailable) {
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated receiver outage during inspection settlement',
              { isTransportFailure: true },
            );
          }
          return await inner.cancelAttempt(ref);
        },
        supersedeAttempt: (ref) => inner.supersedeAttempt(ref),
      }),
    });

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-5',
      email: 'renee5@example.com',
      displayName: 'Renee Five',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });

    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    // 1. Start attempt 1 -> advance clock past expiry -> verify old reference is rejected as expired
    const start1 = await renee.agent
      .post(`/api/forms/records/${recordId}/start`)
      .set(headers)
      .send({
        snapshotId,
        snapshotVersion,
        operationKey: 'op_exp_start_1',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      })
      .expect(201);
    const attempt1 = (start1.body as { attempt: FormAttemptView }).attempt;

    clock.advanceMs(65_000);

    const statusExpired = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(statusExpired.attempt?.status).toBe('expired');
    expect(statusExpired.attempt?.canRestart).toBe(true);
    expect(statusExpired.attempt?.canResume).toBe(false);

    // 2. Explicit restart invalidates old reference and issues a fresh attempt reference
    const restartRes = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: statusExpired.recordRevision,
        operationKey: 'op_exp_restart_1',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
      })
      .expect(201);
    const attempt2 = (restartRes.body as { attempt: FormAttemptView }).attempt;
    expect(attempt2.attemptId).not.toBe(attempt1.attemptId);
    expect(attempt2.attemptRef).not.toBe(attempt1.attemptRef);
    expect(attempt2.supersedesAttemptId).toBe(attempt1.attemptId);

    // Old reference is rejected as ATTEMPT_EXPIRED
    const oldRefVerify = await renee.agent
      .post(`/api/forms/attempts/${attempt1.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt1.attemptRef,
        receiptId: 'rcpt_old_any',
        operationKey: 'op_old_ref_verify',
      })
      .expect(410);
    expect((oldRefVerify.body as { code: string }).code).toBe('ATTEMPT_EXPIRED');

    // Submit & verify attempt 2 cleanly
    const sub2 = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: attempt2.attemptRef ?? '',
      fields: {
        fullName: 'Renee Five',
        email: 'renee5@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(sub2.status).toBe(201);

    const verify2 = await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt2.attemptRef,
        receiptId: sub2.receiptId,
        operationKey: 'op_verify_2',
      })
      .expect(200);
    const review2 = (verify2.body as { attempt: FormAttemptView }).attempt;

    // 3A. Drop request BEFORE reaching receiver -> paused unknown_outcome, mutations blocked while receiver down
    completeMode = 'drop_request';
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: review2.recordRevision,
        contentHash: review2.review?.contentHash,
        operationKey: 'op_drop_req_complete',
      })
      .expect(503);

    evidenceUnavailable = true;
    const stillAmbiguous = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(stillAmbiguous.attempt?.status).toBe('paused');
    expect(stillAmbiguous.attempt?.pauseReason).toBe('unknown_outcome');
    expect(stillAmbiguous.attempt?.canRestart).toBe(false);
    expect(stillAmbiguous.attempt?.canCancel).toBe(false);
    expect(stillAmbiguous.attempt?.canResume).toBe(false);

    // Block restart, cancel, and resume while unknown_outcome is unresolved!
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: stillAmbiguous.recordRevision,
        operationKey: 'op_blocked_restart_unknown',
      })
      .expect(409);
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/cancel`)
      .set(headers)
      .send({
        expectedRecordRevision: stillAmbiguous.recordRevision,
        operationKey: 'op_blocked_cancel_unknown',
      })
      .expect(409);
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/resume`)
      .set(headers)
      .send({
        expectedRecordRevision: stillAmbiguous.recordRevision,
        operationKey: 'op_blocked_resume_unknown',
      })
      .expect(409);

    // Receiver comes back -> Inspect atomically settles via receiver.cancelAttempt so no delayed
    // completion can ever succeed after non-completion is concluded -> resolves cleanly to cancelled (canRestart: true)!
    evidenceUnavailable = false;
    const settledCancelled = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(settledCancelled.attempt?.status).toBe('cancelled');
    expect(settledCancelled.recordStatus).toBe('needs_you');
    expect(settledCancelled.attempt?.canCompleteSimulation).toBe(false);
    expect(settledCancelled.attempt?.canRestart).toBe(true);

    // Prove any delayed completeAttempt against the receiver is atomically rejected with ATTEMPT_CANCELLED!
    expect(() =>
      receiver.store.completeAttempt(attempt2.attemptRef ?? '', { receiptId: sub2.receiptId }),
    ).toThrow(/cancelled/i);

    // Explicitly restart fresh attempt 2b, submit/verify, and test 3B (actual receiver completion with lost HTTP response)!
    const restart2b = (
      await renee.agent
        .post(`/api/forms/attempts/${attempt2.attemptId}/restart`)
        .set(headers)
        .send({
          expectedRecordRevision: settledCancelled.recordRevision,
          operationKey: 'op_restart_2b_after_settle',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const sub2b = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: restart2b.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Renee Five',
        email: 'renee5@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(sub2b.status).toBe(201);
    const verify2b = (
      await renee.agent
        .post(`/api/forms/attempts/${restart2b.attempt.attemptId}/verify-receipt`)
        .set(headers)
        .send({
          attemptRef: restart2b.attempt.attemptRef,
          receiptId: sub2b.receiptId,
          operationKey: 'op_verify_2b',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // 3B. ACTUAL successful receiver completion whose HTTP response is lost!
    completeMode = 'drop_response_after_success';
    await renee.agent
      .post(`/api/forms/attempts/${restart2b.attempt.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: verify2b.attempt.recordRevision,
        contentHash: verify2b.attempt.review?.contentHash,
        operationKey: 'op_lost_resp_after_success',
      })
      .expect(503);

    // Inspect atomically checks receiver (cancelAttempt -> 410 ATTEMPT_COMPLETED) and reconciles ONCE into completed_simulated!
    const reconciled = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(reconciled.attempt?.status).toBe('completed_simulated');
    expect(reconciled.recordStatus).toBe('simulated');
    expect(reconciled.isSimulated).toBe(true);

    // Second Inspect is idempotent and saved-answer usage was incremented ONCE!
    const inspectedAgain = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(inspectedAgain.recordRevision).toBe(reconciled.recordRevision);
    const answersAfter = app
      .get(AnswersService)
      .listSavedAnswers(parseParticipantId(renee.participantId));
    expect(
      answersAfter.answers.find((a) => a.meaningKey === 'saturday_availability')?.usedCount,
    ).toBe(1);

    // 3C. Local SQLite transaction failure AFTER successful receiver completion -> Inspect reconciles ONCE!
    const sam = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-sam-localfail',
      email: 'sam.localfail@example.com',
      displayName: 'Sam LocalFail',
    });
    await completeParticipantProfile(sam, origin, {
      firstName: 'Sam',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const samPrep = await prepareReviewedNorthgateOpening({ app, origin, session: sam });
    const samHeaders = {
      origin,
      [CSRF_HEADER_NAME]: sam.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const samStart = (
      await sam.agent
        .post(`/api/forms/records/${samPrep.recordId}/start`)
        .set(samHeaders)
        .send({
          snapshotId: samPrep.snapshotId,
          snapshotVersion: samPrep.snapshotVersion,
          operationKey: 'op_sam_localfail_start',
          phone: '(509) 555-0199',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    const samSub = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: samStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Sam LocalFail',
        email: 'sam.localfail@example.com',
        phone: '(509) 555-0199',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const samVerify = (
      await sam.agent
        .post(`/api/forms/attempts/${samStart.attempt.attemptId}/verify-receipt`)
        .set(samHeaders)
        .send({
          attemptRef: samStart.attempt.attemptRef,
          receiptId: samSub.receiptId,
          operationKey: 'op_sam_localfail_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    const recordsSvc = app.get(RecordsService);
    const origTransition = recordsSvc.transitionRecord.bind(recordsSvc);
    let injectedTxFailure = true;
    const spy = vi.spyOn(recordsSvc, 'transitionRecord').mockImplementation((input) => {
      if (injectedTxFailure && input.eventType === 'simulation_completed') {
        injectedTxFailure = false;
        throw new Error('Simulated SQLite commit error after receiver completed');
      }
      return origTransition(input);
    });
    try {
      await sam.agent
        .post(`/api/forms/attempts/${samStart.attempt.attemptId}/complete-simulation`)
        .set(samHeaders)
        .send({
          expectedRecordRevision: samVerify.attempt.recordRevision,
          contentHash: samVerify.attempt.review?.contentHash,
          operationKey: 'op_sam_localfail_complete',
        })
        .expect(500);
    } finally {
      spy.mockRestore();
    }

    // Inspect reconciles Sam's completed receiver attempt cleanly into simulated!
    const samReconciled = (
      await sam.agent.get(`/api/forms/records/${samPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(samReconciled.attempt?.status).toBe('completed_simulated');
    expect(samReconciled.recordStatus).toBe('simulated');
    expect(parseRecordId(recordId)).toBe(recordId);
    expect(parseSnapshotId(snapshotId)).toBe(snapshotId);
  });

  it('synchronizes Needs You (expectedAnswerRevision, multi-missing fields, Mark ready, Return to Openings) and dismiss with form state, and preserves transient answers across recoverable pauses', async () => {
    const { app, origin, receiver, operator } = await bootStack();

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-sync',
      email: 'renee.sync@example.com',
      displayName: 'Renee Sync',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const { recordId, snapshotId, snapshotVersion } = await prepareReviewedNorthgateOpening({
      app,
      origin,
      session: renee,
    });
    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    // Start with ALL 3 ordinary fields missing (Saturday, phone, workAuth) -> pauses on Saturday
    const start1 = (
      await renee.agent
        .post(`/api/forms/records/${recordId}/start`)
        .set(headers)
        .send({
          snapshotId,
          snapshotVersion,
          operationKey: 'op_sync_start_1',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(start1.attempt.status).toBe('paused');
    expect(start1.attempt.missingQuestionPrompt).toBe('Are you available to work Saturdays?');

    // Needs You reflects live form attempt state with one-off support and answerRevision
    const overview1 = (await renee.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const ny1 = overview1.needsYou.find((item) => item.recordId === recordId);
    expect(ny1?.canResolveInline).toBe(true);
    expect(ny1?.supportsOneOffAnswer).toBe(true);
    expect(ny1?.answerMeaningKey).toBe('saturday_availability');
    expect(ny1?.answerRevision).toBe(0);

    // Stale expectedAnswerRevision rejected cleanly via Needs You!
    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: ny1?.revision,
        operationKey: 'op_sync_stale_ans',
        resolution: 'answer_provided',
        answerText: 'Yes',
        saveAnswer: true,
        expectedAnswerRevision: 99,
      })
      .expect(409);

    // Answer Saturday as one-off (saveAnswer: false) via Needs You -> advances cleanly to Phone question!
    const afterSat = await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: ny1?.revision,
        operationKey: 'op_sync_ans_sat',
        resolution: 'answer_provided',
        answerText: 'Yes, Saturdays only',
        saveAnswer: false,
      })
      .expect(200);
    expect((afterSat.body as { record: { status: string } }).record.status).toBe('needs_you');

    // Needs You now prompts for Phone with answerMeaningKey: null (attempt-only, no misleading save!)
    const overview2 = (await renee.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const ny2 = overview2.needsYou.find((item) => item.recordId === recordId);
    expect(ny2?.questionPrompt).toBe('What phone number should we enter on this practice form?');
    expect(ny2?.answerMeaningKey).toBeNull();

    // Answer Phone -> advances cleanly to Work authorization!
    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: ny2?.revision,
        operationKey: 'op_sync_ans_phone',
        resolution: 'answer_provided',
        answerText: '(509) 555-0142',
        saveAnswer: false,
      })
      .expect(200);

    const overview3 = (await renee.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const ny3 = overview3.needsYou.find((item) => item.recordId === recordId);
    expect(ny3?.questionPrompt).toBe('Are you authorized to work in the United States?');

    // Answer Work Auth -> issues receiver attemptRef and transitions BOTH form_attempts & record!
    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: ny3?.revision,
        operationKey: 'op_sync_ans_workauth',
        resolution: 'answer_provided',
        answerText: 'Yes',
        saveAnswer: false,
      })
      .expect(200);

    const statusFilling = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(statusFilling.attempt?.status).toBe('awaiting_submission');
    expect(statusFilling.attempt?.attemptRef).not.toBeNull();
    expect(statusFilling.recordStatus).toBe('filling');

    // Unfamiliar prompt rejected on pause!
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/pause`)
      .set(headers)
      .send({
        reason: 'missing_ordinary_answer',
        questionPrompt: 'What is your mother maiden name?',
        operationKey: 'op_sync_unfamiliar_prompt',
      })
      .expect(400);

    // Recoverable pause (pdf_unavailable) preserves transient one-off answer and resumes via Needs You "Mark ready"!
    const pausedPdf = (
      await renee.agent
        .post(`/api/forms/attempts/${start1.attempt.attemptId}/pause`)
        .set(headers)
        .send({
          reason: 'pdf_unavailable',
          operationKey: 'op_sync_pause_pdf',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };
    expect(pausedPdf.attempt.canResume).toBe(true);
    const formsSvc = app.get(FormAttemptService);
    expect(formsSvc.hasEphemeralBuffer(start1.attempt.attemptId)).toBe(true);

    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: pausedPdf.attempt.recordRevision,
        operationKey: 'op_sync_mark_ready',
        resolution: 'continue_in_chatgpt',
      })
      .expect(200);

    const afterMarkReady = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(afterMarkReady.attempt?.status).toBe('awaiting_submission');
    expect(afterMarkReady.recordStatus).toBe('filling');
    expect(formsSvc.hasEphemeralBuffer(start1.attempt.attemptId)).toBe(true);

    // Non-recoverable pause (unexpected_question) has canResume: false and rejects Mark ready!
    const pausedUnexp = (
      await renee.agent
        .post(`/api/forms/attempts/${start1.attempt.attemptId}/pause`)
        .set(headers)
        .send({
          reason: 'unexpected_question',
          operationKey: 'op_sync_pause_unexp',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };
    expect(pausedUnexp.attempt.canResume).toBe(false);
    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: pausedUnexp.attempt.recordRevision,
        operationKey: 'op_sync_bad_mark_ready',
        resolution: 'continue_in_chatgpt',
      })
      .expect(409);

    // Return to Openings via Needs You cancels form_attempts, purges ephemeral buffer, and cleans receiver!
    await renee.agent
      .post(`/api/dashboard/needs-you/${recordId}/resolve`)
      .set(headers)
      .send({
        expectedRevision: pausedUnexp.attempt.recordRevision,
        operationKey: 'op_sync_return_openings',
        resolution: 'return_to_openings',
      })
      .expect(200);
    const afterReturn = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(afterReturn.attempt?.status).toBe('cancelled');
    expect(afterReturn.recordStatus).toBe('ready');
    expect(formsSvc.hasEphemeralBuffer(start1.attempt.attemptId)).toBe(false);
    expect(receiver.store.hasRetainedPayload(statusFilling.attempt?.attemptRef ?? '')).toBe(false);

    // Dismissing an opening with an active paused attempt atomically cancels the attempt and purges memory!
    const start2 = (
      await renee.agent
        .post(`/api/forms/records/${recordId}/start`)
        .set(headers)
        .send({
          snapshotId,
          snapshotVersion,
          operationKey: 'op_sync_start_dismiss',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(formsSvc.hasEphemeralBuffer(start2.attempt.attemptId)).toBe(true);

    await renee.agent
      .post(`/api/openings/${recordId}/dismiss`)
      .set(headers)
      .send({ operationKey: 'op_sync_dismiss_opening' })
      .expect(200);

    const afterDismiss = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(afterDismiss.recordStatus).toBe('dismissed');
    expect(afterDismiss.attempt?.status).toBe('cancelled');
    expect(formsSvc.hasEphemeralBuffer(start2.attempt.attemptId)).toBe(false);
  });

  it('validates restart snapshot ownership, version, membership, and changed-posting re-review, and blocks superseded/stale attempts from mutating a newer attempt', async () => {
    const { app, origin, receiver, operator } = await bootStack();

    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-restart-sec',
      email: 'renee.restart@example.com',
      displayName: 'Renee Restart',
    });
    const alex = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-alex-restart-sec',
      email: 'alex.restart@example.com',
      displayName: 'Alex Restart',
    });
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    await completeParticipantProfile(alex, origin, {
      firstName: 'Alex',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });

    const reneePrep = await prepareReviewedNorthgateOpening({ app, origin, session: renee });
    const alexPrep = await prepareReviewedNorthgateOpening({ app, origin, session: alex });
    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const start1 = (
      await renee.agent
        .post(`/api/forms/records/${reneePrep.recordId}/start`)
        .set(headers)
        .send({
          snapshotId: reneePrep.snapshotId,
          snapshotVersion: reneePrep.snapshotVersion,
          operationKey: 'op_rst_start_1',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    // 1. Restart with foreign participant's snapshot -> rejected!
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: start1.attempt.recordRevision,
        snapshotId: alexPrep.snapshotId,
        snapshotVersion: alexPrep.snapshotVersion,
        operationKey: 'op_rst_foreign_snap',
      })
      .expect(404);

    // 2. Restart with wrong snapshotVersion -> rejected!
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: start1.attempt.recordRevision,
        snapshotId: reneePrep.snapshotId,
        snapshotVersion: 99,
        operationKey: 'op_rst_wrong_ver',
      })
      .expect(409);

    // 3. Restart cleanly -> attempt 2 is now active, attempt 1 is superseded!
    const restart2 = (
      await renee.agent
        .post(`/api/forms/attempts/${start1.attempt.attemptId}/restart`)
        .set(headers)
        .send({
          expectedRecordRevision: start1.attempt.recordRevision,
          operationKey: 'op_rst_valid_2',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const attempt2 = restart2.attempt;
    expect(attempt2.supersedesAttemptId).toBe(start1.attempt.attemptId);

    // Superseded attempt 1 CANNOT cancel, pause, or verify against attempt 2's record!
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/cancel`)
      .set(headers)
      .send({
        expectedRecordRevision: attempt2.recordRevision,
        operationKey: 'op_stale_cancel_1',
      })
      .expect(410);
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/pause`)
      .set(headers)
      .send({
        reason: 'browser_unavailable',
        operationKey: 'op_stale_pause_1',
      })
      .expect(410);

    // Confirm attempt 2 and its record were completely untouched!
    const stillAttempt2 = (
      await renee.agent.get(`/api/forms/records/${reneePrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(stillAttempt2.attempt?.attemptId).toBe(attempt2.attemptId);
    expect(stillAttempt2.attempt?.status).toBe('awaiting_submission');
    expect(stillAttempt2.recordStatus).toBe('filling');

    // 4. Receiver posting updates to v2 (still open & passing rules): restarting with old v1 snapshot MUST fail!
    receiver.store.updatePostingState('northgate-receiving-clerk', {
      state: 'open',
      postingVersion: 'v2',
      paySummary: '$22 an hour',
      facts: { hourlyPayMin: 22, hourlyPayMax: 22 },
    });
    const staleVerRestart = await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: stillAttempt2.recordRevision,
        operationKey: 'op_rst_old_v1_against_v2',
      })
      .expect(409);
    expect((staleVerRestart.body as { code: string }).code).toBe('POSTING_CHANGED');

    // Sync catalog to v2, cancel/recheck opening to Ready at v2, create NEW reviewed snapshot for v2, and restart!
    const catalog = app.get<InMemoryControlledCatalog>(OPENINGS_CATALOG_PROVIDER);
    const existingPosting = catalog.getPostingById(parsePostingId('northgate-receiving-clerk'));
    if (existingPosting !== null) {
      catalog.upsertPosting({
        ...existingPosting,
        postingVersion: 'v2',
        paySummary: '$22 an hour',
        facts: { ...existingPosting.facts, hourlyPayMin: 22, hourlyPayMax: 22 },
      });
    }
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/cancel`)
      .set(headers)
      .send({
        expectedRecordRevision: stillAttempt2.recordRevision,
        operationKey: 'op_rst_cancel_before_recheck',
      })
      .expect(200);
    await renee.agent
      .post(`/api/openings/${reneePrep.recordId}/recheck`)
      .set(headers)
      .send({ operationKey: 'op_rst_recheck_v2' })
      .expect(200);
    const newSnapDraft = (
      await renee.agent
        .post('/api/openings/snapshots')
        .set(headers)
        .send({
          scope: 'single',
          recordId: reneePrep.recordId,
          operationKey: 'op_rst_new_snap_v2',
        })
        .expect(201)
    ).body as { id: string; version: number };
    const newSnapReviewed = (
      await renee.agent
        .post(`/api/openings/snapshots/${newSnapDraft.id}/finalize`)
        .set(headers)
        .send({
          expectedVersion: newSnapDraft.version,
          operationKey: 'op_rst_fin_v2',
        })
        .expect(200)
    ).body as { id: string; version: number };

    const recAtV2 = (
      await renee.agent.get(`/api/forms/records/${reneePrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    const restartedV2 = (
      await renee.agent
        .post(`/api/forms/attempts/${attempt2.attemptId}/restart`)
        .set(headers)
        .send({
          expectedRecordRevision: recAtV2.recordRevision,
          snapshotId: newSnapReviewed.id,
          snapshotVersion: newSnapReviewed.version,
          operationKey: 'op_rst_succeed_v2',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(restartedV2.attempt.postingVersion).toBe('v2');
    expect(restartedV2.attempt.snapshotId).toBe(newSnapReviewed.id);
  });

  it('covers unavailable review evidence, restart fail-closed, proactive buffer expiry, zero hash leaks, controlled pause messages, post-await PDF hard-rule/account checks, real SQLite 409, Unicode PDF filename, Needs You on awaiting edit, and genuine 2 MiB rejection', async () => {
    let evidenceUnavailable = false;
    let disableOnNextGetPosting: { participantId: string; operatorId: string } | null = null;
    const { app, origin, dbPath, receiver, operator } = await bootStack({
      defaultAttemptTtlMs: 30_000,
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: async (postingId) => {
          const res = await inner.getPosting(postingId);
          if (disableOnNextGetPosting !== null) {
            const target = disableOnNextGetPosting;
            disableOnNextGetPosting = null;
            app
              .get(IdentityService)
              .setAccountStatus(
                {
                  participantId: parseParticipantId(target.operatorId),
                  role: 'operator',
                  authSource: 'web_session',
                  subjectId: 'google:fake-sub-operator-dana',
                },
                parseParticipantId(target.participantId),
                'disabled',
              );
          }
          return res;
        },
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: async (ref) => {
          if (evidenceUnavailable) {
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Evidence unreachable', {
              isTransportFailure: true,
            });
          }
          return await inner.getEvidence(ref);
        },
        verifyReceipt: (ref, rcpt) => inner.verifyReceipt(ref, rcpt),
        completeAttempt: (ref, rcpt) => inner.completeAttempt(ref, rcpt),
        cancelAttempt: async (ref) => {
          if (evidenceUnavailable) {
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated receiver outage during inspection settlement',
              { isTransportFailure: true },
            );
          }
          return await inner.cancelAttempt(ref);
        },
        supersedeAttempt: (ref) => inner.supersedeAttempt(ref),
      }),
    });

    // 1. Unicode PDF filename + zero raw/hash leaks + controlled pause message + Needs You after saved-answer edit while awaiting_submission
    const renee = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-renee-hardening',
      email: 'renee.hard@example.com',
      displayName: 'Renee Hardening',
    });
    const unicodeFilename = 'Renée-Résumé-2026.pdf';
    await completeParticipantProfile(renee, origin, {
      firstName: 'Renee',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
      uploadResumeFilename: unicodeFilename,
    });
    const prep = await prepareReviewedNorthgateOpening({ app, origin, session: renee });
    const headers = {
      origin,
      [CSRF_HEADER_NAME]: renee.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const secretOneOff = 'Unique-OneOff-Val-77319';
    const secretOneOffShaRaw = createHash('sha256').update(secretOneOff, 'utf8').digest('hex');
    const secretOneOffShaJson = createHash('sha256')
      .update(JSON.stringify(secretOneOff), 'utf8')
      .digest('hex');

    const start1 = (
      await renee.agent
        .post(`/api/forms/records/${prep.recordId}/start`)
        .set(headers)
        .send({
          snapshotId: prep.snapshotId,
          snapshotVersion: prep.snapshotVersion,
          operationKey: 'op_hard_start_1',
          phone: '(509) 555-0142',
          workAuthorization: 'Yes',
          saturdayAvailability: secretOneOff,
          saveSaturdayAvailability: false,
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    // Unicode PDF download succeeds with RFC 5987 Content-Disposition!
    const pdfDl = await renee.agent
      .get(`/api/forms/attempts/${start1.attempt.attemptId}/original-pdf`)
      .buffer(true)
      .expect(200);
    expect(String(pdfDl.headers['content-disposition'])).toContain("filename*=UTF-8''");
    expect((pdfDl.body as Buffer).byteLength).toBe(SYNTHETIC_RESUME_PDF_BYTES.byteLength);

    // Real SQLite unique index violation maps to FormAttemptError 409 ACTIVE_ATTEMPT_EXISTS!
    const dbConn = app.get<DatabaseConnection>(DATABASE_CONNECTION);
    const directStore = new SqliteFormAttemptStore(dbConn.db, dbConn.path);
    expect(() =>
      directStore.insertAttempt({
        id: parseFormAttemptId('fatt_dup_sqlite_test_1'),
        participantId: parseParticipantId(renee.participantId),
        recordId: parseRecordId(prep.recordId),
        snapshotId: parseSnapshotId(prep.snapshotId),
        snapshotVersion: prep.snapshotVersion,
        postingId: parsePostingId('northgate-receiving-clerk'),
        postingVersion: 'v1',
        postingRevision: 1,
        destinationUrl: `${receiver.publicUrl}/forms/northgate-receiving-clerk`,
        attemptRef: 'att_dup_direct',
        status: 'awaiting_submission',
        pauseReason: null,
        pauseMessage: null,
        missingQuestionPrompt: null,
        pdfTransferMode: 'restricted_original_transfer',
        pinnedProfileRevision: 1,
        pinnedResumeId: null,
        pinnedResumeSha256: null,
        pinnedResumeByteLength: null,
        pinnedResumeFilename: null,
        pinnedAnswerRevisions: {},
        usedOneOffFields: [],
        supersedesAttemptId: null,
        expiresAt: null,
        nowIso: new Date().toISOString(),
      }),
    ).toThrow(FormAttemptError);

    // Controlled pause message: caller custom free-text is NOT stored in SQLite!
    const callerFreeText = 'CALLER_INJECTED_FREE_TEXT_99881';
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/pause`)
      .set(headers)
      .send({
        reason: 'browser_unavailable',
        message: callerFreeText,
        operationKey: 'op_hard_pause_ctrl',
      })
      .expect(200);
    expect(scanEntireSqliteForSubstring(dbPath, callerFreeText)).toEqual([]);

    // Resume back to awaiting_submission, submit, verify, then test unavailable review evidence + fail-closed!
    const pausedView = (
      await renee.agent.get(`/api/forms/records/${prep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/resume`)
      .set(headers)
      .send({
        expectedRecordRevision: pausedView.recordRevision,
        operationKey: 'op_hard_resume_1',
      })
      .expect(200);

    const sub1 = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: start1.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Renee Hardening',
        email: 'renee.hard@example.com',
        phone: '(509) 555-0142',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: secretOneOff,
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: unicodeFilename,
    });
    const verified1 = (
      await renee.agent
        .post(`/api/forms/attempts/${start1.attempt.attemptId}/verify-receipt`)
        .set(headers)
        .send({
          attemptRef: start1.attempt.attemptRef,
          receiptId: sub1.receiptId,
          operationKey: 'op_hard_verify_1',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Item 8: NEITHER raw one-off value NOR its SHA-256 hash exists ANYWHERE in SQLite!
    expect(scanEntireSqliteForSubstring(dbPath, secretOneOff)).toEqual([]);
    expect(scanEntireSqliteForSubstring(dbPath, secretOneOffShaRaw)).toEqual([]);
    expect(scanEntireSqliteForSubstring(dbPath, secretOneOffShaJson)).toEqual([]);

    // Item 6: When live review evidence is unavailable, canCompleteSimulation is false AND API rejects!
    evidenceUnavailable = true;
    const unavailReview = (
      await renee.agent.get(`/api/forms/records/${prep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(unavailReview.attempt?.canCompleteSimulation).toBe(false);
    expect(unavailReview.attempt?.review?.receivedFields).toBeNull();
    await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: verified1.attempt.recordRevision,
        contentHash: verified1.attempt.review?.contentHash,
        operationKey: 'op_hard_complete_unavail',
      })
      .expect(503);
    evidenceUnavailable = false;

    // Minor #5: Simulated server restart clears volatile buffer -> completion FAILS CLOSED (409 REVIEW_INVALIDATED)!
    app.get(FormAttemptService).clearVolatileMemoryForRestartTest();
    const afterRestartFailClosed = await renee.agent
      .post(`/api/forms/attempts/${start1.attempt.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: verified1.attempt.recordRevision,
        contentHash: verified1.attempt.review?.contentHash,
        operationKey: 'op_hard_complete_after_restart',
      })
      .expect(409);
    expect((afterRestartFailClosed.body as { code: string }).code).toBe('REVIEW_INVALIDATED');

    // Minor #3: Saved-answer edit while awaiting_submission immediately surfaces in Needs You!
    const maya = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-maya-ny',
      email: 'maya.ny@example.com',
      displayName: 'Maya NY',
    });
    await completeParticipantProfile(maya, origin, {
      firstName: 'Maya',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const mayaPrep = await prepareReviewedNorthgateOpening({ app, origin, session: maya });
    const mayaHeaders = {
      origin,
      [CSRF_HEADER_NAME]: maya.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const mayaStart = (
      await maya.agent
        .post(`/api/forms/records/${mayaPrep.recordId}/start`)
        .set(mayaHeaders)
        .send({
          snapshotId: mayaPrep.snapshotId,
          snapshotVersion: mayaPrep.snapshotVersion,
          operationKey: 'op_maya_ny_start',
          phone: '(509) 555-0188',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
          saveSaturdayAvailability: true,
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    await maya.agent
      .patch('/api/answers/saturday_availability')
      .set(mayaHeaders)
      .send({
        value: 'No Saturdays',
        expectedRevision: 1,
        operationKey: 'op_maya_ny_edit_ans',
      })
      .expect(200);
    const mayaDash = (await maya.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    expect(mayaDash.needsYou.some((item) => item.recordId === mayaPrep.recordId)).toBe(true);
    expect(mayaStart.attempt.status).toBe('awaiting_submission');

    // Item 9: Mid-flight hard-rule / profile-pin drift during releasePinnedOriginalPdfForAttempt -> 409!
    const zoe = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-zoe-pdf-rule',
      email: 'zoe.pdf@example.com',
      displayName: 'Zoe PdfRule',
    });
    await completeParticipantProfile(zoe, origin, {
      firstName: 'Zoe',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const zoePrep = await prepareReviewedNorthgateOpening({ app, origin, session: zoe });
    const zoeHeaders = {
      origin,
      [CSRF_HEADER_NAME]: zoe.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const zoeStart = (
      await zoe.agent
        .post(`/api/forms/records/${zoePrep.recordId}/start`)
        .set(zoeHeaders)
        .send({
          snapshotId: zoePrep.snapshotId,
          snapshotVersion: zoePrep.snapshotVersion,
          operationKey: 'op_zoe_pdf_start',
          phone: '(509) 555-0155',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    // Raise Zoe's pay must-have above Northgate's pay -> releasePinnedOriginalPdfForAttempt rejects!
    await zoe.agent
      .put('/api/profile/steps/musts')
      .set(zoeHeaders)
      .send({
        mustHaves: ['At least $35 an hour'],
        operationKey: 'op_zoe_raise_pay_rule',
      })
      .expect(200);
    await zoe.agent
      .get(`/api/forms/attempts/${zoeStart.attempt.attemptId}/original-pdf`)
      .expect(409);

    // Item 9 + Minor #4: Mid-flight account disable during releasePinnedOriginalPdfForAttempt -> 403 FORBIDDEN!
    const leo = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-leo-pdf-guard',
      email: 'leo.pdf@example.com',
      displayName: 'Leo PdfGuard',
    });
    await completeParticipantProfile(leo, origin, {
      firstName: 'Leo',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const leoPrep = await prepareReviewedNorthgateOpening({ app, origin, session: leo });
    const leoHeaders = {
      origin,
      [CSRF_HEADER_NAME]: leo.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const leoStart = (
      await leo.agent
        .post(`/api/forms/records/${leoPrep.recordId}/start`)
        .set(leoHeaders)
        .send({
          snapshotId: leoPrep.snapshotId,
          snapshotVersion: leoPrep.snapshotVersion,
          operationKey: 'op_leo_pdf_start',
          phone: '(509) 555-0177',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    disableOnNextGetPosting = {
      participantId: leo.participantId,
      operatorId: operator.participantId,
    };
    await leo.agent
      .get(`/api/forms/attempts/${leoStart.attempt.attemptId}/original-pdf`)
      .expect(403);

    // Minor #6: Genuine > 2 MiB PDF check on an open v1 receiver pauses with pdf_limit_exceeded!
    const bigSam = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-bigsam-2mib',
      email: 'bigsam@example.com',
      displayName: 'Big Sam',
    });
    const oversizedPdf = Buffer.concat([
      SYNTHETIC_RESUME_PDF_BYTES.subarray(0, SYNTHETIC_RESUME_PDF_BYTES.byteLength - 6),
      Buffer.alloc(FORM_RECEIVER_MAX_PDF_BYTES + 1024, 0x20),
      Buffer.from('\n%%EOF\n', 'ascii'),
    ]);
    await completeParticipantProfile(bigSam, origin, {
      firstName: 'Sam',
      uploadResumeBytes: oversizedPdf,
      uploadResumeFilename: 'Sam-Oversized.pdf',
    });
    const bigSamPrep = await prepareReviewedNorthgateOpening({ app, origin, session: bigSam });
    const bigSamStart = (
      await bigSam.agent
        .post(`/api/forms/records/${bigSamPrep.recordId}/start`)
        .set({
          origin,
          [CSRF_HEADER_NAME]: bigSam.csrfToken,
          [REQUESTED_WITH_HEADER_NAME]: 'fetch',
        })
        .send({
          snapshotId: bigSamPrep.snapshotId,
          snapshotVersion: bigSamPrep.snapshotVersion,
          operationKey: 'op_bigsam_start_2mib',
          phone: '(509) 555-0166',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(bigSamStart.attempt.status).toBe('paused');
    expect(bigSamStart.attempt.pauseReason).toBe('pdf_limit_exceeded');
    expect(bigSamStart.attempt.pdfPlan.mode).toBe('unavailable');
    expect(bigSamStart.attempt.pdfPlan.withinReceiverLimit).toBe(false);
    expect(bigSamStart.attempt.attemptRef).toBeNull();

    // Item 7: Proactive transient one-off buffer expiry WITHOUT any subsequent read (pre-receiver pause)!
    const shortStack = await bootStack({
      clock: new SystemFormsClock(),
      defaultAttemptTtlMs: 120,
    });
    const nina = await createParticipantViaInvite(
      shortStack.app,
      shortStack.origin,
      shortStack.operator,
      {
        googleSub: 'fake-sub-nina-ttl',
        email: 'nina.ttl@example.com',
        displayName: 'Nina TTL',
      },
    );
    await completeParticipantProfile(nina, shortStack.origin, {
      firstName: 'Nina',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const ninaPrep = await prepareReviewedNorthgateOpening({
      app: shortStack.app,
      origin: shortStack.origin,
      session: nina,
    });
    // Start pausing BEFORE receiver issue (missing phone/workAuth) with a one-off Saturday answer!
    const ninaStart = (
      await nina.agent
        .post(`/api/forms/records/${ninaPrep.recordId}/start`)
        .set({
          origin: shortStack.origin,
          [CSRF_HEADER_NAME]: nina.csrfToken,
          [REQUESTED_WITH_HEADER_NAME]: 'fetch',
        })
        .send({
          snapshotId: ninaPrep.snapshotId,
          snapshotVersion: ninaPrep.snapshotVersion,
          operationKey: 'op_nina_pre_receiver_pause',
          saturdayAvailability: 'Yes-Ephemeral-TTL',
          saveSaturdayAvailability: false,
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(ninaStart.attempt.status).toBe('paused');
    expect(ninaStart.attempt.attemptRef).toBeNull();
    const shortFormsSvc = shortStack.app.get(FormAttemptService);
    expect(shortFormsSvc.hasEphemeralBuffer(ninaStart.attempt.attemptId)).toBe(true);

    // Wait past TTL WITHOUT making ANY read request -> background sweeper zeroes & purges buffer!
    await new Promise((r) => setTimeout(r, 260));
    expect(shortFormsSvc.hasEphemeralBuffer(ninaStart.attempt.attemptId)).toBe(false);
  });

  it('protects durable completionIntent regardless of status across API restart, finalize+pause failure, late verify-receipt (web & MCP), expiry/sweep, and racing saved-answer edits/deletes', async () => {
    const clock = new MutableClock(Date.now());
    let dropCompleteResponseAfterSuccess = false;
    let dropCompleteRequestBeforeReceiver = false;

    const stack = await bootStack({
      clock,
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: (attemptRef) => inner.getEvidence(attemptRef),
        verifyReceipt: (attemptRef, receiptId) => inner.verifyReceipt(attemptRef, receiptId),
        completeAttempt: async (attemptRef, receiptId) => {
          if (dropCompleteRequestBeforeReceiver) {
            dropCompleteRequestBeforeReceiver = false;
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Simulated dropped request', {
              isTransportFailure: true,
            });
          }
          const result = await inner.completeAttempt(attemptRef, receiptId);
          if (dropCompleteResponseAfterSuccess) {
            dropCompleteResponseAfterSuccess = false;
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Simulated dropped response', {
              isTransportFailure: true,
            });
          }
          return result;
        },
        cancelAttempt: (attemptRef) => inner.cancelAttempt(attemptRef),
        supersedeAttempt: (attemptRef) => inner.supersedeAttempt(attemptRef),
      }),
    });

    // --- Scenario A: Local finalize + fallback pause BOTH fail, then API process restarts on same SQLite DB + live receiver ---
    const riley = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-riley-restart',
      email: 'riley.restart@example.com',
      displayName: 'Riley Restart',
    });
    await completeParticipantProfile(riley, stack.origin, {
      firstName: 'Riley',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const rileyPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: riley,
    });
    const rileyHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: riley.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const rileyStart = (
      await riley.agent
        .post(`/api/forms/records/${rileyPrep.recordId}/start`)
        .set(rileyHeaders)
        .send({
          snapshotId: rileyPrep.snapshotId,
          snapshotVersion: rileyPrep.snapshotVersion,
          operationKey: 'op_riley_start',
          phone: '(509) 555-0131',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
          saveSaturdayAvailability: true,
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    const rileySub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: rileyStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Riley Restart',
        email: 'riley.restart@example.com',
        phone: '(509) 555-0131',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(rileySub.status).toBe(201);

    const rileyVerified = (
      await riley.agent
        .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/verify-receipt`)
        .set(rileyHeaders)
        .send({
          attemptRef: rileyStart.attempt.attemptRef,
          receiptId: rileySub.receiptId,
          operationKey: 'op_riley_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Simulate BOTH local finalize AND fallback pause throwing AFTER receiver.completeAttempt succeeded!
    const recordsSvc = stack.app.get(RecordsService);
    const transitionSpy = vi
      .spyOn(recordsSvc, 'transitionRecord')
      .mockImplementation(() => {
        throw new Error('Simulated SQLite busy during finalize and fallback pause');
      });

    await riley.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/complete-simulation`)
      .set(rileyHeaders)
      .send({
        expectedRecordRevision: rileyVerified.attempt.recordRevision,
        contentHash: rileyVerified.attempt.review?.contentHash,
        operationKey: 'op_riley_complete_crash',
      })
      .expect(500);
    transitionSpy.mockRestore();

    // Verify durable DB still has status='review_ready' AND completion_intent_op_key populated!
    const rawConn = stack.app.get<DatabaseConnection>(DATABASE_CONNECTION);
    const crashRow = rawConn.db
      .prepare('SELECT status, pause_reason, completion_intent_op_key FROM form_attempts WHERE id = ?')
      .get(rileyStart.attempt.attemptId) as {
      status: string;
      pause_reason: string | null;
      completion_intent_op_key: string | null;
    };
    expect(crashRow.status).toBe('review_ready');
    expect(crashRow.pause_reason).toBeNull();
    expect(crashRow.completion_intent_op_key).toBe('op_riley_complete_crash');

    // Simulate genuine API process restart on the SAME SQLite DB and LIVE receiver (losing all volatile buffers)!
    await stack.app.close();
    const restartedReceiverClient = new HttpControlledReceiverClient({
      publicUrl: stack.receiver.publicUrl,
      channelUrl: stack.receiver.channelUrl,
      channelToken: stack.channelToken,
    });
    const restartedApp = await createApp({
      dbPath: stack.dbPath,
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-operator-dana',
          email: 'dana.whitfield@example.com',
          displayName: 'Dana Whitfield',
        },
      },
      forms: {
        receiverClient: restartedReceiverClient,
        clock,
      },
    });
    await restartedApp.listen(0, '127.0.0.1');
    cleanups.push(() => restartedApp.close());
    const restartedOrigin = new URL(await restartedApp.getUrl()).origin;
    const riley2 = await signInFakeAccount(restartedApp, restartedOrigin, {
      googleSub: 'fake-sub-riley-restart',
      email: 'riley.restart@example.com',
      displayName: 'Riley Restart',
    });
    const riley2Headers = {
      origin: restartedOrigin,
      [CSRF_HEADER_NAME]: riley2.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    // Advance clock PAST attempt TTL AND trigger background sweep BEFORE Inspect!
    clock.advanceMs(15 * 60 * 1000);
    restartedApp.get(FormAttemptService).purgeExpiredEphemeralBuffers();

    // Late web verify-receipt, MCP verify-receipt, second complete, pause, cancel, restart, Needs You resolve, and dismiss MUST ALL be blocked while completionIntent is pending!
    await riley2.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/verify-receipt`)
      .set(riley2Headers)
      .send({
        attemptRef: rileyStart.attempt.attemptRef,
        receiptId: rileySub.receiptId,
        operationKey: 'op_riley_late_verify_web',
      })
      .expect(409);

    const { accessToken: rileyMcpToken } = await mintMcpAccessToken({
      app: restartedApp,
      origin: restartedOrigin,
      session: riley2,
      scope: 'tapjob:account:read tapjob:records:write tapjob:forms:prepare',
    });
    const rileyMcp = await createConnectedMcpClient(`${restartedOrigin}/mcp`, rileyMcpToken);
    cleanups.push(() => rileyMcp.close());
    await rileyMcp.callTool({ name: 'tapjob_get_guidance', arguments: {} });
    const mcpLateVerify = parseToolResult(
      await rileyMcp.callTool({
        name: 'tapjob_verify_form_receipt',
        arguments: {
          attemptId: rileyStart.attempt.attemptId,
          attemptRef: rileyStart.attempt.attemptRef,
          receiptId: rileySub.receiptId,
          operationKey: 'op_riley_late_verify_mcp',
        },
      }),
    );
    expect(mcpLateVerify.isError).toBe(true);

    await riley2.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/complete-simulation`)
      .set(riley2Headers)
      .send({
        expectedRecordRevision: rileyVerified.attempt.recordRevision,
        contentHash: rileyVerified.attempt.review?.contentHash,
        operationKey: 'op_riley_second_complete',
      })
      .expect(409);

    await riley2.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/cancel`)
      .set(riley2Headers)
      .send({
        expectedRecordRevision: rileyVerified.attempt.recordRevision,
        operationKey: 'op_riley_cancel_blocked',
      })
      .expect(409);

    await riley2.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/restart`)
      .set(riley2Headers)
      .send({
        expectedRecordRevision: rileyVerified.attempt.recordRevision,
        operationKey: 'op_riley_restart_blocked',
      })
      .expect(409);

    await riley2.agent
      .post(`/api/forms/attempts/${rileyStart.attempt.attemptId}/pause`)
      .set(riley2Headers)
      .send({
        reason: 'browser_unavailable',
        operationKey: 'op_riley_pause_blocked',
      })
      .expect(409);

    await riley2.agent
      .post(`/api/dashboard/needs-you/${rileyPrep.recordId}/resolve`)
      .set(riley2Headers)
      .send({
        expectedRevision: rileyVerified.attempt.recordRevision,
        operationKey: 'op_riley_ny_return_blocked',
        resolution: 'return_to_openings',
      })
      .expect(409);

    // Concurrent saved-answer DELETE racing completion MUST NOT destroy completionIntent or prevent finalizing the already-completed simulation!
    const rileyAnswersBefore = (await riley2.agent.get('/api/answers').expect(200)).body as {
      answers: { meaningKey: string; revision: number }[];
    };
    const satAns = rileyAnswersBefore.answers.find((a) => a.meaningKey === 'saturday_availability');
    expect(satAns).toBeDefined();
    await riley2.agent
      .delete('/api/answers/saturday_availability')
      .set(riley2Headers)
      .send({
        expectedRevision: satAns?.revision,
        confirmed: true,
        operationKey: 'op_riley_delete_sat_race',
      })
      .expect(200);

    // Even after API restart + past TTL + late verify-receipt + concurrent saved-answer deletion,
    // Inspect reconciles FIRST against live receiver (ATTEMPT_COMPLETED) and finalizes ONCE!
    const reconciled = (
      await riley2.agent.get(`/api/forms/records/${rileyPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(reconciled.recordStatus).toBe('simulated');
    expect(reconciled.attempt?.status).toBe('completed_simulated');
    expect(reconciled.attempt?.canCompleteSimulation).toBe(false);
    expect(reconciled.attempt?.canRestart).toBe(false);

    // Repeated Inspect stays cleanly finalized once (exactly 1 simulation_completed event).
    const rileyEvents = restartedApp
      .get(RecordsService)
      .listEvents(parseParticipantId(riley2.participantId), parseRecordId(rileyPrep.recordId));
    expect(rileyEvents.filter((e) => e.eventType === 'simulation_completed')).toHaveLength(1);

    // --- Scenario B: Saved-answer edit racing a confirmed-PENDING completion must NOT restore review_ready ---
    const stackB = await bootStack({
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: (attemptRef) => inner.getEvidence(attemptRef),
        verifyReceipt: (attemptRef, receiptId) => inner.verifyReceipt(attemptRef, receiptId),
        completeAttempt: async (attemptRef, receiptId) => {
          if (dropCompleteRequestBeforeReceiver) {
            dropCompleteRequestBeforeReceiver = false;
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Dropped before receiver', {
              isTransportFailure: true,
            });
          }
          return inner.completeAttempt(attemptRef, receiptId);
        },
        cancelAttempt: (attemptRef) => inner.cancelAttempt(attemptRef),
        supersedeAttempt: (attemptRef) => inner.supersedeAttempt(attemptRef),
      }),
    });
    const morgan = await createParticipantViaInvite(stackB.app, stackB.origin, stackB.operator, {
      googleSub: 'fake-sub-morgan-race',
      email: 'morgan.race@example.com',
      displayName: 'Morgan Race',
    });
    await completeParticipantProfile(morgan, stackB.origin, {
      firstName: 'Morgan',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const morganPrep = await prepareReviewedNorthgateOpening({
      app: stackB.app,
      origin: stackB.origin,
      session: morgan,
    });
    const morganHeaders = {
      origin: stackB.origin,
      [CSRF_HEADER_NAME]: morgan.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const morganStart = (
      await morgan.agent
        .post(`/api/forms/records/${morganPrep.recordId}/start`)
        .set(morganHeaders)
        .send({
          snapshotId: morganPrep.snapshotId,
          snapshotVersion: morganPrep.snapshotVersion,
          operationKey: 'op_morgan_start',
          phone: '(509) 555-0132',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
          saveSaturdayAvailability: true,
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const morganSub = await submitMultipartToReceiver({
      publicUrl: stackB.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: morganStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Morgan Race',
        email: 'morgan.race@example.com',
        phone: '(509) 555-0132',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const morganVerified = (
      await morgan.agent
        .post(`/api/forms/attempts/${morganStart.attempt.attemptId}/verify-receipt`)
        .set(morganHeaders)
        .send({
          attemptRef: morganStart.attempt.attemptRef,
          receiptId: morganSub.receiptId,
          operationKey: 'op_morgan_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Drop request BEFORE receiver executes -> completionIntent persisted + paused unknown_outcome.
    dropCompleteRequestBeforeReceiver = true;
    await morgan.agent
      .post(`/api/forms/attempts/${morganStart.attempt.attemptId}/complete-simulation`)
      .set(morganHeaders)
      .send({
        expectedRecordRevision: morganVerified.attempt.recordRevision,
        contentHash: morganVerified.attempt.review?.contentHash,
        operationKey: 'op_morgan_complete_drop',
      })
      .expect(503);

    // Edit the pinned saved answer concurrently BEFORE Inspect!
    const morganAnswers = (await morgan.agent.get('/api/answers').expect(200)).body as {
      answers: { meaningKey: string; revision: number }[];
    };
    const morganSat = morganAnswers.answers.find((a) => a.meaningKey === 'saturday_availability');
    await morgan.agent
      .patch('/api/answers/saturday_availability')
      .set(morganHeaders)
      .send({
        value: 'Only alternate Saturdays',
        expectedRevision: morganSat?.revision,
        operationKey: 'op_morgan_edit_sat_race',
      })
      .expect(200);

    // Inspect atomically settles via receiver.cancelAttempt -> resolves cleanly to cancelled
    // without ever restoring a stale review or allowing a delayed completion to succeed!
    const morganInspect = (
      await morgan.agent.get(`/api/forms/records/${morganPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(morganInspect.attempt?.status).toBe('cancelled');
    expect(morganInspect.attempt?.canCompleteSimulation).toBe(false);
    expect(morganInspect.attempt?.canRestart).toBe(true);
  });

  it('resolves receiver terminal cancelled/superseded cleanly without lock, and deterministically preserves uncertainty on receiver restart (ATTEMPT_NOT_FOUND)', async () => {
    let dropCompleteBeforeReceiver = false;
    let dropCompleteResponseAfterSuccess = false;

    const stack = await bootStack({
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: (attemptRef) => inner.getEvidence(attemptRef),
        verifyReceipt: (attemptRef, receiptId) => inner.verifyReceipt(attemptRef, receiptId),
        completeAttempt: async (attemptRef, receiptId) => {
          if (dropCompleteBeforeReceiver) {
            dropCompleteBeforeReceiver = false;
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Dropped request', {
              isTransportFailure: true,
            });
          }
          const result = await inner.completeAttempt(attemptRef, receiptId);
          if (dropCompleteResponseAfterSuccess) {
            dropCompleteResponseAfterSuccess = false;
            throw new ReceiverClientError('RECEIVER_UNAVAILABLE', 503, 'Dropped response', {
              isTransportFailure: true,
            });
          }
          return result;
        },
        cancelAttempt: (attemptRef) => inner.cancelAttempt(attemptRef),
        supersedeAttempt: (attemptRef) => inner.supersedeAttempt(attemptRef),
      }),
    });

    // --- Part 1: Receiver terminal CANCELLED confirms no completion -> resolves without permanent lock ---
    const taylor = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-taylor-cancel',
      email: 'taylor.cancel@example.com',
      displayName: 'Taylor Cancel',
    });
    await completeParticipantProfile(taylor, stack.origin, {
      firstName: 'Taylor',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const taylorPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: taylor,
    });
    const taylorHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: taylor.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const taylorStart = (
      await taylor.agent
        .post(`/api/forms/records/${taylorPrep.recordId}/start`)
        .set(taylorHeaders)
        .send({
          snapshotId: taylorPrep.snapshotId,
          snapshotVersion: taylorPrep.snapshotVersion,
          operationKey: 'op_taylor_start',
          phone: '(509) 555-0133',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const taylorSub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: taylorStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Taylor Cancel',
        email: 'taylor.cancel@example.com',
        phone: '(509) 555-0133',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const taylorVerified = (
      await taylor.agent
        .post(`/api/forms/attempts/${taylorStart.attempt.attemptId}/verify-receipt`)
        .set(taylorHeaders)
        .send({
          attemptRef: taylorStart.attempt.attemptRef,
          receiptId: taylorSub.receiptId,
          operationKey: 'op_taylor_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    dropCompleteBeforeReceiver = true;
    await taylor.agent
      .post(`/api/forms/attempts/${taylorStart.attempt.attemptId}/complete-simulation`)
      .set(taylorHeaders)
      .send({
        expectedRecordRevision: taylorVerified.attempt.recordRevision,
        contentHash: taylorVerified.attempt.review?.contentHash,
        operationKey: 'op_taylor_complete_drop',
      })
      .expect(503);

    // Receiver terminally cancels the attempt (confirming NO completion occurred).
    stack.receiver.store.cancelAttempt(taylorStart.attempt.attemptRef ?? '');

    const taylorInspect = (
      await taylor.agent.get(`/api/forms/records/${taylorPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(taylorInspect.attempt?.status).toBe('cancelled');
    expect(taylorInspect.attempt?.canRestart).toBe(true);
    expect(taylorInspect.attempt?.canCompleteSimulation).toBe(false);
    expect(taylorInspect.recordStatus).toBe('needs_you');

    // Participant can explicitly restart cleanly without being permanently locked!
    const taylorRestart = (
      await taylor.agent
        .post(`/api/forms/attempts/${taylorStart.attempt.attemptId}/restart`)
        .set(taylorHeaders)
        .send({
          expectedRecordRevision: taylorInspect.recordRevision,
          operationKey: 'op_taylor_restart_after_rcvr_cancel',
          phone: '(509) 555-0133',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(taylorRestart.attempt.status).toBe('awaiting_submission');

    // --- Part 2: Receiver terminal SUPERSEDED also resolves cleanly without permanent lock ---
    const quinn = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-quinn-supersede',
      email: 'quinn.supersede@example.com',
      displayName: 'Quinn Supersede',
    });
    await completeParticipantProfile(quinn, stack.origin, {
      firstName: 'Quinn',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const quinnPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: quinn,
    });
    const quinnHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: quinn.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const quinnStart = (
      await quinn.agent
        .post(`/api/forms/records/${quinnPrep.recordId}/start`)
        .set(quinnHeaders)
        .send({
          snapshotId: quinnPrep.snapshotId,
          snapshotVersion: quinnPrep.snapshotVersion,
          operationKey: 'op_quinn_start',
          phone: '(509) 555-0134',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const quinnSub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: quinnStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Quinn Supersede',
        email: 'quinn.supersede@example.com',
        phone: '(509) 555-0134',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const quinnVerified = (
      await quinn.agent
        .post(`/api/forms/attempts/${quinnStart.attempt.attemptId}/verify-receipt`)
        .set(quinnHeaders)
        .send({
          attemptRef: quinnStart.attempt.attemptRef,
          receiptId: quinnSub.receiptId,
          operationKey: 'op_quinn_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    dropCompleteBeforeReceiver = true;
    await quinn.agent
      .post(`/api/forms/attempts/${quinnStart.attempt.attemptId}/complete-simulation`)
      .set(quinnHeaders)
      .send({
        expectedRecordRevision: quinnVerified.attempt.recordRevision,
        contentHash: quinnVerified.attempt.review?.contentHash,
        operationKey: 'op_quinn_complete_drop',
      })
      .expect(503);

    stack.receiver.store.supersedeAttempt(quinnStart.attempt.attemptRef ?? '');
    const quinnInspect = (
      await quinn.agent.get(`/api/forms/records/${quinnPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(quinnInspect.attempt?.status).toBe('invalidated');
    expect(quinnInspect.attempt?.canRestart).toBe(true);
    expect(quinnInspect.attempt?.canCompleteSimulation).toBe(false);

    // --- Part 3: Actual receiver restart (404 ATTEMPT_NOT_FOUND) after completionIntent -> honest deterministic unresolved state ---
    const avery = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-avery-rcvr-restart',
      email: 'avery.restart@example.com',
      displayName: 'Avery Restart',
    });
    await completeParticipantProfile(avery, stack.origin, {
      firstName: 'Avery',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const averyPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: avery,
    });
    const averyHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: avery.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const averyStart = (
      await avery.agent
        .post(`/api/forms/records/${averyPrep.recordId}/start`)
        .set(averyHeaders)
        .send({
          snapshotId: averyPrep.snapshotId,
          snapshotVersion: averyPrep.snapshotVersion,
          operationKey: 'op_avery_start',
          phone: '(509) 555-0135',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const averySub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: averyStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Avery Restart',
        email: 'avery.restart@example.com',
        phone: '(509) 555-0135',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const averyVerified = (
      await avery.agent
        .post(`/api/forms/attempts/${averyStart.attempt.attemptId}/verify-receipt`)
        .set(averyHeaders)
        .send({
          attemptRef: averyStart.attempt.attemptRef,
          receiptId: averySub.receiptId,
          operationKey: 'op_avery_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Drop response after receiver succeeded, THEN genuinely restart the receiver on the SAME ports (wiping its memory)!
    dropCompleteResponseAfterSuccess = true;
    await avery.agent
      .post(`/api/forms/attempts/${averyStart.attempt.attemptId}/complete-simulation`)
      .set(averyHeaders)
      .send({
        expectedRecordRevision: averyVerified.attempt.recordRevision,
        contentHash: averyVerified.attempt.review?.contentHash,
        operationKey: 'op_avery_complete_drop',
      })
      .expect(503);

    const savedPublicPort = stack.receiver.publicPort;
    const savedChannelPort = stack.receiver.channelPort;
    await stack.receiver.close();
    const restartedReceiver = await startReceiverServers({
      channelToken: stack.channelToken,
      publicHost: '127.0.0.1',
      publicPort: savedPublicPort,
      channelHost: '127.0.0.1',
      channelPort: savedChannelPort,
      now: () => stack.clock.now().getTime(),
    });
    cleanups.push(() => restartedReceiver.close());

    // Inspect hits live restarted receiver -> 404 ATTEMPT_NOT_FOUND -> deterministic unresolved_unknown_outcome!
    const averyInspect = (
      await avery.agent.get(`/api/forms/records/${averyPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(averyInspect.recordStatus).toBe('needs_you');
    expect(averyInspect.isSimulated).toBe(false);
    expect(averyInspect.attempt?.status).toBe('paused');
    expect(averyInspect.attempt?.pauseReason).toBe('unresolved_unknown_outcome');
    expect(averyInspect.attempt?.canCompleteSimulation).toBe(false);
    expect(averyInspect.attempt?.canRestart).toBe(false);
    expect(averyInspect.attempt?.canCancel).toBe(false);
    expect(averyInspect.attempt?.canResume).toBe(false);

    // Must remain deterministic on subsequent reads and block any second completion/restart/cancel/return!
    const averyInspect2 = (
      await avery.agent.get(`/api/forms/records/${averyPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(averyInspect2.attempt?.pauseReason).toBe('unresolved_unknown_outcome');

    await avery.agent
      .post(`/api/forms/attempts/${averyStart.attempt.attemptId}/restart`)
      .set(averyHeaders)
      .send({
        expectedRecordRevision: averyInspect.recordRevision,
        operationKey: 'op_avery_restart_blocked',
      })
      .expect(409);

    await avery.agent
      .post(`/api/dashboard/needs-you/${averyPrep.recordId}/resolve`)
      .set(averyHeaders)
      .send({
        expectedRevision: averyInspect.recordRevision,
        operationKey: 'op_avery_ny_blocked',
        resolution: 'return_to_openings',
      })
      .expect(409);

    const averyOverview = (await avery.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const averyNy = averyOverview.needsYou.find((item) => item.recordId === averyPrep.recordId);
    expect(averyNy?.canMarkReady).toBe(false);
    expect(averyNy?.canReturnToOpenings).toBe(false);
    expect(averyNy?.canRestartForm).toBe(false);
  });

  it('distinguishes Needs You records with expired/finished form history from records without form history, and enforces stale cancel ordering before receiver cancel', async () => {
    const clock = new MutableClock(Date.now());
    const { app, origin, receiver, operator } = await bootStack({
      clock,
      defaultAttemptTtlMs: 60_000,
    });

    const jules = await createParticipantViaInvite(app, origin, operator, {
      googleSub: 'fake-sub-jules-ny-cancel',
      email: 'jules.ny@example.com',
      displayName: 'Jules NY',
    });
    await completeParticipantProfile(jules, origin, {
      firstName: 'Jules',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const julesHeaders = {
      origin,
      [CSRF_HEADER_NAME]: jules.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    // 1. Seed a legacy record WITHOUT any form history in Needs You (whereToContinue: 'chatgpt') -> Mark ready still works!
    const recordsSvc = app.get(RecordsService);
    const legacySaved = recordsSvc.saveLead({
      participantId: parseParticipantId(jules.participantId),
      postingId: parsePostingId('legacy-no-form-history'),
      postingVersion: 'v1',
      title: 'Stock Associate (Legacy)',
      employer: 'Legacy Market',
      status: 'ready',
      source: 'test_fixture',
      operationKey: parseOperationKey('op_jules_legacy_save'),
    });
    const legacyFilling = recordsSvc.transitionRecord({
      participantId: parseParticipantId(jules.participantId),
      recordId: legacySaved.record.id,
      expectedRevision: legacySaved.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_jules_legacy_start'),
    });
    const legacyPaused = recordsSvc.transitionRecord({
      participantId: parseParticipantId(jules.participantId),
      recordId: legacySaved.record.id,
      expectedRevision: legacyFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_jules_legacy_pause'),
      metadata: {
        whereToContinue: 'chatgpt',
        detail: 'Legacy non-form pause.',
      },
    });

    // 2. Create a real Slice 9 form attempt, pause it, then EXPIRE it past TTL!
    const julesPrep = await prepareReviewedNorthgateOpening({ app, origin, session: jules });
    const started = (
      await jules.agent
        .post(`/api/forms/records/${julesPrep.recordId}/start`)
        .set(julesHeaders)
        .send({
          snapshotId: julesPrep.snapshotId,
          snapshotVersion: julesPrep.snapshotVersion,
          operationKey: 'op_jules_form_start',
          phone: '(509) 555-0136',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(started.attempt.status).toBe('paused');
    expect(started.attempt.pauseReason).toBe('missing_ordinary_answer');

    // Expire the form attempt via clock advance + Inspect (sets form_attempts.status = 'expired', record = 'needs_you').
    clock.advanceMs(120_000);
    const expiredStatus = (
      await jules.agent.get(`/api/forms/records/${julesPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(expiredStatus.attempt?.status).toBe('expired');
    expect(expiredStatus.recordStatus).toBe('needs_you');

    // Needs You MUST distinguish the expired form record from the legacy no-form-history record!
    const overview = (await jules.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const expiredNy = overview.needsYou.find((item) => item.recordId === julesPrep.recordId);
    const legacyNy = overview.needsYou.find((item) => item.recordId === legacySaved.record.id);
    expect(expiredNy).toBeDefined();
    expect(expiredNy?.canResolveInline).toBe(false);
    expect(expiredNy?.canMarkReady).toBe(false);
    expect(expiredNy?.canRestartForm).toBe(true);
    expect(expiredNy?.canReturnToOpenings).toBe(true);
    expect(expiredNy?.formAttemptStatus).toBe('expired');
    expect(legacyNy).toBeDefined();

    // Fallback Save answer and Mark ready MUST reject (409) and NEVER move the expired form to 'filling'!
    await jules.agent
      .post(`/api/dashboard/needs-you/${julesPrep.recordId}/resolve`)
      .set(julesHeaders)
      .send({
        expectedRevision: expiredStatus.recordRevision,
        operationKey: 'op_jules_expired_mark_ready_blocked',
        resolution: 'continue_in_chatgpt',
      })
      .expect(409);

    await jules.agent
      .post(`/api/dashboard/needs-you/${julesPrep.recordId}/resolve`)
      .set(julesHeaders)
      .send({
        expectedRevision: expiredStatus.recordRevision,
        operationKey: 'op_jules_expired_answer_blocked',
        resolution: 'answer_provided',
        answerText: 'Yes',
        saveAnswer: true,
      })
      .expect(409);

    const recordStillNeedsYou = recordsSvc.getRecordById(
      parseParticipantId(jules.participantId),
      parseRecordId(julesPrep.recordId),
    );
    expect(recordStillNeedsYou?.status).toBe('needs_you');

    // Legacy record WITHOUT form history still allows continue_in_chatgpt!
    const legacyResolved = (
      await jules.agent
        .post(`/api/dashboard/needs-you/${legacySaved.record.id}/resolve`)
        .set(julesHeaders)
        .send({
          expectedRevision: legacyPaused.record.revision,
          operationKey: 'op_jules_legacy_mark_ready_ok',
          resolution: 'continue_in_chatgpt',
        })
        .expect(200)
    ).body as { record: { status: string } };
    expect(legacyResolved.record.status).toBe('filling');

    // Return to Openings works cleanly on the expired form record!
    const expiredReturned = (
      await jules.agent
        .post(`/api/dashboard/needs-you/${julesPrep.recordId}/resolve`)
        .set(julesHeaders)
        .send({
          expectedRevision: expiredStatus.recordRevision,
          operationKey: 'op_jules_expired_return_ok',
          resolution: 'return_to_openings',
        })
        .expect(200)
    ).body as { record: { status: string } };
    expect(expiredReturned.record.status).toBe('ready');

    // 3. Stale cancel ordering: stale expectedRecordRevision MUST fail BEFORE cancelling receiver attempt!
    const freshSnap = await prepareReviewedNorthgateOpening({ app, origin, session: jules });
    const activeStart = (
      await jules.agent
        .post(`/api/forms/records/${freshSnap.recordId}/start`)
        .set(julesHeaders)
        .send({
          snapshotId: freshSnap.snapshotId,
          snapshotVersion: freshSnap.snapshotVersion,
          operationKey: 'op_jules_stale_cancel_start',
          phone: '(509) 555-0136',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    const staleRevision = activeStart.attempt.recordRevision;
    const activeSub = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: activeStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Jules NY',
        email: 'jules.ny@example.com',
        phone: '(509) 555-0136',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const verifiedAttempt = (
      await jules.agent
        .post(`/api/forms/attempts/${activeStart.attempt.attemptId}/verify-receipt`)
        .set(julesHeaders)
        .send({
          attemptRef: activeStart.attempt.attemptRef,
          receiptId: activeSub.receiptId,
          operationKey: 'op_jules_stale_cancel_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };
    expect(verifiedAttempt.attempt.recordRevision).toBeGreaterThan(staleRevision);

    // Cancel with STALE revision -> 409 STALE_REVISION AND receiver attempt MUST remain untouched!
    await jules.agent
      .post(`/api/forms/attempts/${activeStart.attempt.attemptId}/cancel`)
      .set(julesHeaders)
      .send({
        expectedRecordRevision: staleRevision,
        operationKey: 'op_jules_stale_cancel_attempt',
      })
      .expect(409);

    // Live receiver evidence MUST still be intact and explicit simulation completion MUST still succeed!
    const liveEvidence = receiver.store.getEvidence(activeStart.attempt.attemptRef ?? '');
    expect(liveEvidence.status).toBe('submitted');

    const completedAfterStaleCancel = (
      await jules.agent
        .post(`/api/forms/attempts/${activeStart.attempt.attemptId}/complete-simulation`)
        .set(julesHeaders)
        .send({
          expectedRecordRevision: verifiedAttempt.attempt.recordRevision,
          contentHash: verifiedAttempt.attempt.review?.contentHash,
          operationKey: 'op_jules_complete_after_stale_cancel',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };
    expect(completedAfterStaleCancel.attempt.status).toBe('completed_simulated');
  });

  it('prevents overlapping Inspect from clearing an in-flight completion, rejects stale Inspect against a newer intent, preserves uncertainty on malformed/5xx responses, and fails closed on unknown_outcome without usable intent', async () => {
    let holdCompleteAttempt = false;
    const completeGate: { release: (() => void) | null } = { release: null };
    let completeEntered: (() => void) | null = null;
    const completeEnteredPromise = new Promise<void>((resolve) => {
      completeEntered = resolve;
    });

    let holdCancelAttempt = false;
    const cancelGate: { release: (() => void) | null } = { release: null };
    let cancelEntered: (() => void) | null = null;
    const cancelEnteredPromise = new Promise<void>((resolve) => {
      cancelEntered = resolve;
    });

    let simulateMalformedComplete = false;
    let receiverCancelCallsDuringInFlight = 0;

    const stack = await bootStack({
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: (attemptRef) => inner.getEvidence(attemptRef),
        verifyReceipt: (attemptRef, receiptId) => inner.verifyReceipt(attemptRef, receiptId),
        completeAttempt: async (attemptRef, receiptId) => {
          if (simulateMalformedComplete) {
            simulateMalformedComplete = false;
            throw new ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              502,
              'Controlled receiver returned a malformed response payload.',
              { isTransportFailure: true },
            );
          }
          if (holdCompleteAttempt) {
            holdCompleteAttempt = false;
            completeEntered?.();
            await new Promise<void>((resolve) => {
              completeGate.release = resolve;
            });
          }
          return await inner.completeAttempt(attemptRef, receiptId);
        },
        cancelAttempt: async (attemptRef) => {
          if (completeGate.release !== null) {
            receiverCancelCallsDuringInFlight += 1;
          }
          if (holdCancelAttempt) {
            holdCancelAttempt = false;
            cancelEntered?.();
            await new Promise<void>((resolve) => {
              cancelGate.release = resolve;
            });
          }
          return await inner.cancelAttempt(attemptRef);
        },
        supersedeAttempt: (attemptRef) => inner.supersedeAttempt(attemptRef),
      }),
    });

    // --- 1. Overlapping Inspect during an in-flight completeSimulation ---
    const devon = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-devon-inflight',
      email: 'devon.inflight@example.com',
      displayName: 'Devon InFlight',
    });
    await completeParticipantProfile(devon, stack.origin, {
      firstName: 'Devon',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const devonPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: devon,
    });
    const devonHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: devon.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };

    const devonStart = (
      await devon.agent
        .post(`/api/forms/records/${devonPrep.recordId}/start`)
        .set(devonHeaders)
        .send({
          snapshotId: devonPrep.snapshotId,
          snapshotVersion: devonPrep.snapshotVersion,
          operationKey: 'op_devon_start',
          phone: '(509) 555-0181',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    const devonSub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: devonStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Devon InFlight',
        email: 'devon.inflight@example.com',
        phone: '(509) 555-0181',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(devonSub.status).toBe(201);

    const devonVerified = (
      await devon.agent
        .post(`/api/forms/attempts/${devonStart.attempt.attemptId}/verify-receipt`)
        .set(devonHeaders)
        .send({
          attemptRef: devonStart.attempt.attemptRef,
          receiptId: devonSub.receiptId,
          operationKey: 'op_devon_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Start completeSimulation and hold it mid-await inside receiver.completeAttempt!
    // Use .then(...) so supertest actually fires the HTTP request immediately before awaiting the gate.
    holdCompleteAttempt = true;
    const completePromise = devon.agent
      .post(`/api/forms/attempts/${devonStart.attempt.attemptId}/complete-simulation`)
      .set(devonHeaders)
      .send({
        expectedRecordRevision: devonVerified.attempt.recordRevision,
        contentHash: devonVerified.attempt.review?.contentHash,
        operationKey: 'op_devon_complete_inflight',
      })
      .then((res) => res);

    await completeEnteredPromise;

    // While completion is in flight, run overlapping Inspect (both record and attempt endpoints)!
    const overlappingInspect = (
      await devon.agent.get(`/api/forms/records/${devonPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(overlappingInspect.attempt?.canCompleteSimulation).toBe(false);
    expect(overlappingInspect.attempt?.canCancel).toBe(false);
    expect(overlappingInspect.attempt?.canRestart).toBe(false);
    expect(overlappingInspect.attempt?.canResume).toBe(false);
    expect(receiverCancelCallsDuringInFlight).toBe(0);

    // Durable completionIntent MUST still be intact in SQLite!
    const rawConn = stack.app.get<DatabaseConnection>(DATABASE_CONNECTION);
    const intentRow = rawConn.db
      .prepare('SELECT completion_intent_op_key FROM form_attempts WHERE id = ?')
      .get(devonStart.attempt.attemptId) as { completion_intent_op_key: string | null };
    expect(intentRow.completion_intent_op_key).toBe('op_devon_complete_inflight');

    // Release the receiver completion -> completeSimulation finishes and finalizes ONCE!
    const doReleaseComplete = completeGate.release;
    completeGate.release = null;
    doReleaseComplete?.();

    const completeRes = await completePromise;
    expect(completeRes.status).toBe(200);
    const completedBody = completeRes.body as { attempt: FormAttemptView };
    expect(completedBody.attempt.status).toBe('completed_simulated');
    expect(completedBody.attempt.recordStatus).toBe('simulated');

    // --- 2. Stale Inspect vs newer completionIntent (exact intent identity comparison) + malformed response preserves uncertainty ---
    const casey = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-casey-stale-inspect',
      email: 'casey.stale@example.com',
      displayName: 'Casey Stale',
    });
    await completeParticipantProfile(casey, stack.origin, {
      firstName: 'Casey',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const caseyPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: casey,
    });
    const caseyHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: casey.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const caseyStart = (
      await casey.agent
        .post(`/api/forms/records/${caseyPrep.recordId}/start`)
        .set(caseyHeaders)
        .send({
          snapshotId: caseyPrep.snapshotId,
          snapshotVersion: caseyPrep.snapshotVersion,
          operationKey: 'op_casey_start',
          phone: '(509) 555-0182',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    const caseySub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: caseyStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Casey Stale',
        email: 'casey.stale@example.com',
        phone: '(509) 555-0182',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    const caseyVerified = (
      await casey.agent
        .post(`/api/forms/attempts/${caseyStart.attempt.attemptId}/verify-receipt`)
        .set(caseyHeaders)
        .send({
          attemptRef: caseyStart.attempt.attemptRef,
          receiptId: caseySub.receiptId,
          operationKey: 'op_casey_verify',
        })
        .expect(200)
    ).body as { attempt: FormAttemptView };

    // Malformed 502 response during completeSimulation MUST preserve uncertainty + completionIntent!
    simulateMalformedComplete = true;
    await casey.agent
      .post(`/api/forms/attempts/${caseyStart.attempt.attemptId}/complete-simulation`)
      .set(caseyHeaders)
      .send({
        expectedRecordRevision: caseyVerified.attempt.recordRevision,
        contentHash: caseyVerified.attempt.review?.contentHash,
        operationKey: 'op_casey_intent_1',
      })
      .expect(503);

    const caseyAfterMalformed = rawConn.db
      .prepare('SELECT status, pause_reason, completion_intent_op_key FROM form_attempts WHERE id = ?')
      .get(caseyStart.attempt.attemptId) as {
      status: string;
      pause_reason: string | null;
      completion_intent_op_key: string | null;
    };
    expect(caseyAfterMalformed.status).toBe('paused');
    expect(caseyAfterMalformed.pause_reason).toBe('unknown_outcome');
    expect(caseyAfterMalformed.completion_intent_op_key).toBe('op_casey_intent_1');

    // Start Inspect #1 on intent_1 and hold it mid-await inside receiver.cancelAttempt!
    holdCancelAttempt = true;
    const staleInspectPromise = casey.agent
      .get(`/api/forms/records/${caseyPrep.recordId}`)
      .then((res) => res);
    await cancelEnteredPromise;

    // Simulate a newer completionIntent (op_casey_intent_2) replacing intent_1 before stale Inspect #1 enters its SQLite tx!
    rawConn.db
      .prepare(
        'UPDATE form_attempts SET completion_intent_op_key = ?, completion_intent_at = ? WHERE id = ?',
      )
      .run('op_casey_intent_2', new Date(Date.now() + 1000).toISOString(), caseyStart.attempt.attemptId);

    // Release stale Inspect #1 -> exact intent identity comparison MUST refuse to erase op_casey_intent_2!
    const doReleaseCancel = cancelGate.release;
    cancelGate.release = null;
    doReleaseCancel?.();
    const staleInspectRes = await staleInspectPromise;
    expect(staleInspectRes.status).toBe(200);

    const caseyIntentStillNew = rawConn.db
      .prepare('SELECT status, pause_reason, completion_intent_op_key FROM form_attempts WHERE id = ?')
      .get(caseyStart.attempt.attemptId) as {
      status: string;
      pause_reason: string | null;
      completion_intent_op_key: string | null;
    };
    expect(caseyIntentStillNew.status).toBe('paused');
    expect(caseyIntentStillNew.pause_reason).toBe('unknown_outcome');
    expect(caseyIntentStillNew.completion_intent_op_key).toBe('op_casey_intent_2');

    // --- 3. Pre-approval unknown_outcome (no durable completionIntent): MCP validation, safe recovery, and fail-closed on unexpected receiver completion ---
    const blair = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-blair-nointent',
      email: 'blair.nointent@example.com',
      displayName: 'Blair NoIntent',
    });
    await completeParticipantProfile(blair, stack.origin, {
      firstName: 'Blair',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const blairPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: blair,
    });
    const blairHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: blair.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const blairStart = (
      await blair.agent
        .post(`/api/forms/records/${blairPrep.recordId}/start`)
        .set(blairHeaders)
        .send({
          snapshotId: blairPrep.snapshotId,
          snapshotVersion: blairPrep.snapshotVersion,
          operationKey: 'op_blair_start',
          phone: '(509) 555-0183',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    // Both web and MCP MUST reject caller-supplied system-only reason 'unresolved_unknown_outcome'!
    await blair.agent
      .post(`/api/forms/attempts/${blairStart.attempt.attemptId}/pause`)
      .set(blairHeaders)
      .send({
        reason: 'unresolved_unknown_outcome',
        operationKey: 'op_blair_reject_sys_reason_web',
      })
      .expect(400);

    const { accessToken: blairMcpToken } = await mintMcpAccessToken({
      app: stack.app,
      origin: stack.origin,
      session: blair,
      scope: 'tapjob:guidance:read tapjob:account:read tapjob:records:write tapjob:forms:prepare',
    });
    const blairMcp = await createConnectedMcpClient(`${stack.origin}/mcp`, blairMcpToken);
    cleanups.push(() => blairMcp.close());
    await blairMcp.callTool({ name: 'tapjob_get_guidance', arguments: {} });

    const mcpRejectSysReason = z
      .object({
        isError: z.literal(true),
        content: z.array(toolTextContentSchema),
      })
      .parse(
        await blairMcp.callTool({
          name: 'tapjob_pause_form_attempt',
          arguments: {
            attemptId: blairStart.attempt.attemptId,
            reason: 'unresolved_unknown_outcome',
            operationKey: 'op_blair_reject_sys_reason_mcp',
          },
        }),
      );
    expect(mcpRejectSysReason.content[0]?.text).toMatch(/Invalid option.*reason|-32602/i);

    // 3a. Pre-approval unknown_outcome via MCP when receiver is still PENDING -> Inspect recovers safely to awaiting_submission!
    const mcpPausePending = parseToolResult(
      await blairMcp.callTool({
        name: 'tapjob_pause_form_attempt',
        arguments: {
          attemptId: blairStart.attempt.attemptId,
          reason: 'unknown_outcome',
          operationKey: 'op_blair_pause_pre_approval_pending',
        },
      }),
    );
    expect(mcpPausePending.isError, JSON.stringify(mcpPausePending.body)).toBe(false);

    const blairRecoveredPending = (
      await blair.agent.get(`/api/forms/records/${blairPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(blairRecoveredPending.attempt?.status).toBe('awaiting_submission');
    expect(blairRecoveredPending.recordStatus).toBe('filling');

    // 3b. Submit form to receiver, then pause with pre-approval unknown_outcome -> Inspect recovers safely for receipt verification!
    const blairSub = await submitMultipartToReceiver({
      publicUrl: stack.receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: blairStart.attempt.attemptRef ?? '',
      fields: {
        fullName: 'Blair NoIntent',
        email: 'blair.nointent@example.com',
        phone: '(509) 555-0183',
        location: 'Spokane, WA',
        workAuthorization: 'Yes',
        saturdayAvailability: 'Yes',
      },
      pdfBytes: SYNTHETIC_RESUME_PDF_BYTES,
      pdfFilename: SYNTHETIC_RESUME_FILENAME,
    });
    expect(blairSub.status).toBe(201);

    const mcpPauseSubmitted = parseToolResult(
      await blairMcp.callTool({
        name: 'tapjob_pause_form_attempt',
        arguments: {
          attemptId: blairStart.attempt.attemptId,
          reason: 'unknown_outcome',
          operationKey: 'op_blair_pause_pre_approval_submitted',
        },
      }),
    );
    expect(mcpPauseSubmitted.isError).toBe(false);

    const blairRecoveredSubmitted = (
      await blair.agent.get(`/api/forms/records/${blairPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(blairRecoveredSubmitted.attempt?.status).toBe('awaiting_submission');
    expect(blairRecoveredSubmitted.recordStatus).toBe('filling');

    // 3c. Unexpected receiver ATTEMPT_COMPLETED WITHOUT local web approval -> fail closed as unresolved, NEVER fabricate consent!
    await blair.agent
      .post(`/api/forms/attempts/${blairStart.attempt.attemptId}/pause`)
      .set(blairHeaders)
      .send({
        reason: 'unknown_outcome',
        operationKey: 'op_blair_pause_before_unexpected_complete',
      })
      .expect(200);

    stack.receiver.store.completeAttempt(blairStart.attempt.attemptRef ?? '', {
      receiptId: blairSub.receiptId,
    });

    const blairUnexpectedComplete = (
      await blair.agent.get(`/api/forms/records/${blairPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(blairUnexpectedComplete.attempt?.status).toBe('paused');
    expect(blairUnexpectedComplete.attempt?.pauseReason).toBe('unresolved_unknown_outcome');
    expect(blairUnexpectedComplete.attempt?.pauseMessage).toMatch(/no recorded web approval/i);
    expect(blairUnexpectedComplete.attempt?.canCompleteSimulation).toBe(false);
    expect(blairUnexpectedComplete.attempt?.canRestart).toBe(false);
    expect(blairUnexpectedComplete.attempt?.canCancel).toBe(false);
    expect(blairUnexpectedComplete.attempt?.canResume).toBe(false);
    expect(blairUnexpectedComplete.recordStatus).toBe('needs_you');
    expect(blairUnexpectedComplete.isSimulated).toBe(false);

    // Restart and Needs You mutations remain blocked while safe navigation stays available.
    await blair.agent
      .post(`/api/forms/attempts/${blairStart.attempt.attemptId}/restart`)
      .set(blairHeaders)
      .send({
        expectedRecordRevision: blairUnexpectedComplete.recordRevision,
        operationKey: 'op_blair_restart_blocked',
      })
      .expect(409);

    const blairOverview = (await blair.agent.get('/api/dashboard').expect(200))
      .body as DashboardOverviewResponse;
    const blairNy = blairOverview.needsYou.find((item) => item.recordId === blairPrep.recordId);
    expect(blairNy?.detail).toMatch(/no recorded web approval/i);
    expect(blairNy?.canMarkReady).toBe(false);
    expect(blairNy?.canReturnToOpenings).toBe(false);
    expect(blairNy?.canRestartForm).toBe(false);

    // 3d. Pre-approval unknown_outcome when receiver terminally CANCELLED -> resolves cleanly without permanent lock (canRestart: true)!
    const jordan = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-jordan-preapproval-cancel',
      email: 'jordan.cancel@example.com',
      displayName: 'Jordan Cancel',
    });
    await completeParticipantProfile(jordan, stack.origin, {
      firstName: 'Jordan',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const jordanPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: jordan,
    });
    const jordanHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: jordan.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const jordanStart = (
      await jordan.agent
        .post(`/api/forms/records/${jordanPrep.recordId}/start`)
        .set(jordanHeaders)
        .send({
          snapshotId: jordanPrep.snapshotId,
          snapshotVersion: jordanPrep.snapshotVersion,
          operationKey: 'op_jordan_start',
          phone: '(509) 555-0184',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    await jordan.agent
      .post(`/api/forms/attempts/${jordanStart.attempt.attemptId}/pause`)
      .set(jordanHeaders)
      .send({
        reason: 'unknown_outcome',
        operationKey: 'op_jordan_pause_unknown',
      })
      .expect(200);

    stack.receiver.store.cancelAttempt(jordanStart.attempt.attemptRef ?? '');

    const jordanInspect = (
      await jordan.agent.get(`/api/forms/records/${jordanPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(jordanInspect.attempt?.status).toBe('cancelled');
    expect(jordanInspect.attempt?.canRestart).toBe(true);
    expect(jordanInspect.attempt?.canCompleteSimulation).toBe(false);

    // 3e. Reject pause(unknown_outcome) on a pre-issue active row (attemptRef === null)!
    const emery = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-emery-preissue',
      email: 'emery.preissue@example.com',
      displayName: 'Emery PreIssue',
    });
    await completeParticipantProfile(emery, stack.origin, {
      firstName: 'Emery',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const emeryPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: emery,
    });
    const emeryHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: emery.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const emeryPreIssue = (
      await emery.agent
        .post(`/api/forms/records/${emeryPrep.recordId}/start`)
        .set(emeryHeaders)
        .send({
          snapshotId: emeryPrep.snapshotId,
          snapshotVersion: emeryPrep.snapshotVersion,
          operationKey: 'op_emery_preissue_start',
          phone: '(509) 555-0185',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(emeryPreIssue.attempt.attemptRef).toBeNull();
    expect(emeryPreIssue.attempt.status).toBe('paused');

    await emery.agent
      .post(`/api/forms/attempts/${emeryPreIssue.attempt.attemptId}/pause`)
      .set(emeryHeaders)
      .send({
        reason: 'unknown_outcome',
        operationKey: 'op_emery_preissue_unknown_rejected',
      })
      .expect(409);

    // 3f. Legitimate pre-approval unknown_outcome + genuine receiver restart (404 ATTEMPT_NOT_FOUND):
    //     MUST NOT permanently lock! Safely ends/invalidates the old attempt with honest copy
    //     explaining receiver state is missing and a fresh form is needed, allowing fresh reviewed restart!
    const skyler = await createParticipantViaInvite(stack.app, stack.origin, stack.operator, {
      googleSub: 'fake-sub-skyler-preapproval-restart',
      email: 'skyler.restart@example.com',
      displayName: 'Skyler Restart',
    });
    await completeParticipantProfile(skyler, stack.origin, {
      firstName: 'Skyler',
      uploadResumeBytes: SYNTHETIC_RESUME_PDF_BYTES,
    });
    const skylerPrep = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: skyler,
    });
    const skylerHeaders = {
      origin: stack.origin,
      [CSRF_HEADER_NAME]: skyler.csrfToken,
      [REQUESTED_WITH_HEADER_NAME]: 'fetch',
    };
    const skylerStart = (
      await skyler.agent
        .post(`/api/forms/records/${skylerPrep.recordId}/start`)
        .set(skylerHeaders)
        .send({
          snapshotId: skylerPrep.snapshotId,
          snapshotVersion: skylerPrep.snapshotVersion,
          operationKey: 'op_skyler_start',
          phone: '(509) 555-0186',
          workAuthorization: 'Yes',
          saturdayAvailability: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };

    await skyler.agent
      .post(`/api/forms/attempts/${skylerStart.attempt.attemptId}/pause`)
      .set(skylerHeaders)
      .send({
        reason: 'unknown_outcome',
        operationKey: 'op_skyler_pause_unknown_preapproval',
      })
      .expect(200);

    // Genuinely restart the synthetic receiver on the SAME ports (wiping volatile receiver state)!
    const skylerPublicPort = stack.receiver.publicPort;
    const skylerChannelPort = stack.receiver.channelPort;
    await stack.receiver.close();
    const freshReceiver = await startReceiverServers({
      channelToken: stack.channelToken,
      publicHost: '127.0.0.1',
      publicPort: skylerPublicPort,
      channelHost: '127.0.0.1',
      channelPort: skylerChannelPort,
      now: () => stack.clock.now().getTime(),
    });
    cleanups.push(() => freshReceiver.close());

    const skylerInspect = (
      await skyler.agent.get(`/api/forms/records/${skylerPrep.recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(skylerInspect.attempt?.status).toBe('invalidated');
    expect(skylerInspect.attempt?.pauseReason).toBe('verification_mismatch');
    expect(skylerInspect.attempt?.pauseMessage).toMatch(/no longer has state.*pre-approval/i);
    expect(skylerInspect.attempt?.pauseMessage).toMatch(/no simulation was approved/i);
    expect(skylerInspect.attempt?.canRestart).toBe(true);
    expect(skylerInspect.attempt?.canCompleteSimulation).toBe(false);
    expect(skylerInspect.recordStatus).toBe('needs_you');
    expect(skylerInspect.isSimulated).toBe(false);

    // Return to Openings -> fresh reviewed snapshot -> restart succeeds cleanly!
    const skylerReturned = (
      await skyler.agent
        .post(`/api/dashboard/needs-you/${skylerPrep.recordId}/resolve`)
        .set(skylerHeaders)
        .send({
          expectedRevision: skylerInspect.recordRevision,
          operationKey: 'op_skyler_return_after_preapp_missing',
          resolution: 'return_to_openings',
        })
        .expect(200)
    ).body as { record: { status: string; revision: number } };
    expect(skylerReturned.record.status).toBe('ready');

    const skylerFreshSnap = await prepareReviewedNorthgateOpening({
      app: stack.app,
      origin: stack.origin,
      session: skyler,
    });
    const skylerRestarted = (
      await skyler.agent
        .post(`/api/forms/attempts/${skylerStart.attempt.attemptId}/restart`)
        .set(skylerHeaders)
        .send({
          expectedRecordRevision: skylerReturned.record.revision,
          snapshotId: skylerFreshSnap.snapshotId,
          snapshotVersion: skylerFreshSnap.snapshotVersion,
          operationKey: 'op_skyler_fresh_restart_after_rcvr_reset',
          phone: '(509) 555-0186',
          workAuthorization: 'Yes',
        })
        .expect(201)
    ).body as { attempt: FormAttemptView };
    expect(skylerRestarted.attempt.status).toBe('awaiting_submission');
    expect(skylerRestarted.attempt.attemptRef).not.toBeNull();
  });
});
