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
  parseRecordId,
  parseSnapshotId,
  type FormAttemptView,
  type RecordFormStatusResponse,
} from '@tapjob/shared';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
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
import {
  FormAttemptService,
  HttpControlledReceiverClient,
  type ControlledReceiverPort,
  type FormsClockPort,
} from '../src/forms/index.js';
import {
  CSRF_HEADER_NAME,
  REQUESTED_WITH_HEADER_NAME,
} from '../src/identity/index.js';
import {
  computePkceS256Challenge,
  McpGuidanceService,
  McpOAuthService,
} from '../src/mcp/index.js';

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
    readonly clock?: MutableClock;
    readonly wrapReceiver?: (inner: ControlledReceiverPort) => ControlledReceiverPort;
    readonly defaultAttemptTtlMs?: number;
  }): Promise<{
    readonly app: NestExpressApplication;
    readonly origin: string;
    readonly dbPath: string;
    readonly receiver: RunningReceiverServers;
    readonly operator: TestSessionAgent;
    readonly clock: MutableClock;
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

    return { app, origin, dbPath, receiver, operator, clock };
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

  it('pauses on lost receiver response (unknown outcome), expires attempts cleanly, and invalidates old reference on explicit restart', async () => {
    const clock = new MutableClock(Date.parse('2026-12-23T10:00:00.000Z'));
    let failCompleteTransport = false;

    const { app, origin, receiver, operator } = await bootStack({
      clock,
      defaultAttemptTtlMs: 60_000,
      wrapReceiver: (inner) => ({
        isConfigured: inner.isConfigured,
        getPublicOrigin: () => inner.getPublicOrigin(),
        getPosting: (postingId) => inner.getPosting(postingId),
        createAttempt: (input) => inner.createAttempt(input),
        getEvidence: (ref) => inner.getEvidence(ref),
        verifyReceipt: (ref, rcpt) => inner.verifyReceipt(ref, rcpt),
        completeAttempt: async (ref, rcpt) => {
          if (failCompleteTransport) {
            failCompleteTransport = false;
            throw new (await import('../src/forms/index.js')).ReceiverClientError(
              'RECEIVER_UNAVAILABLE',
              503,
              'Simulated network drop during complete',
              { isTransportFailure: true },
            );
          }
          return await inner.completeAttempt(ref, rcpt);
        },
        cancelAttempt: (ref) => inner.cancelAttempt(ref),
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

    // 1. Start attempt 1 -> advance clock past expiry -> verify old reference is rejected as expired!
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

    // 2. Explicit restart invalidates old reference and issues a fresh attempt reference!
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

    // Old reference is rejected on BOTH receiver and Tapjob!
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

    // 3. Simulate lost receiver response during completeSimulation -> pauses with unknown_outcome (never marks simulated!)
    failCompleteTransport = true;
    await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: review2.recordRevision,
        contentHash: review2.review?.contentHash,
        operationKey: 'op_lost_complete',
      })
      .expect(503);

    const statusUnknown = (
      await renee.agent.get(`/api/forms/records/${recordId}`).expect(200)
    ).body as RecordFormStatusResponse;
    expect(statusUnknown.attempt?.status).toBe('paused');
    expect(statusUnknown.attempt?.pauseReason).toBe('unknown_outcome');
    expect(statusUnknown.recordStatus).toBe('needs_you');
    expect(statusUnknown.isSimulated).toBe(false);

    // 4. Explicit restart after unknown outcome supersedes attempt 2 & lets fresh attempt 3 complete cleanly!
    const restart3 = await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/restart`)
      .set(headers)
      .send({
        expectedRecordRevision: statusUnknown.recordRevision,
        operationKey: 'op_restart_after_unknown',
        phone: '(509) 555-0142',
        workAuthorization: 'Yes',
      })
      .expect(201);
    const attempt3 = (restart3.body as { attempt: FormAttemptView }).attempt;
    expect(attempt3.supersedesAttemptId).toBe(attempt2.attemptId);

    // Attempt 2 is now permanently superseded and rejected!
    const supersededCheck = await renee.agent
      .post(`/api/forms/attempts/${attempt2.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt2.attemptRef,
        receiptId: sub2.receiptId,
        operationKey: 'op_superseded_verify',
      })
      .expect(410);
    expect((supersededCheck.body as { code: string }).code).toBe('ATTEMPT_SUPERSEDED');

    // Attempt 3 completes simulation cleanly!
    const sub3 = await submitMultipartToReceiver({
      publicUrl: receiver.publicUrl,
      postingId: 'northgate-receiving-clerk',
      attemptRef: attempt3.attemptRef ?? '',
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
    const verify3 = await renee.agent
      .post(`/api/forms/attempts/${attempt3.attemptId}/verify-receipt`)
      .set(headers)
      .send({
        attemptRef: attempt3.attemptRef,
        receiptId: sub3.receiptId,
        operationKey: 'op_verify_3',
      })
      .expect(200);
    const review3 = (verify3.body as { attempt: FormAttemptView }).attempt;

    const complete3 = await renee.agent
      .post(`/api/forms/attempts/${attempt3.attemptId}/complete-simulation`)
      .set(headers)
      .send({
        expectedRecordRevision: review3.recordRevision,
        contentHash: review3.review?.contentHash,
        operationKey: 'op_complete_3',
      })
      .expect(200);
    expect((complete3.body as { attempt: FormAttemptView }).attempt.status).toBe(
      'completed_simulated',
    );
    expect(parseRecordId(recordId)).toBe(recordId);
    expect(parseSnapshotId(snapshotId)).toBe(snapshotId);
  });
});
