import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  parseApplicationDetailResponse,
  parseApplicationsListResponse,
  parseDashboardOverviewResponse,
  parseOperationKey,
  parseParticipantId,
  parsePostingId,
  parseResolveNeedsYouResponse,
} from '@tapjob/shared';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import {
  DEFAULT_FIXTURE_PARTICIPANT_ID,
  isSyntheticFixtureModeEnabled,
  seedSyntheticFixtureRecords,
  type NeedsYouAnswerSubmission,
} from '../src/dashboard/index.js';
import { CSRF_HEADER_NAME } from '../src/identity/index.js';
import { RecordsService } from '../src/records/index.js';

async function signInWithFakeGoogle(
  baseUrl: string,
  identity: { readonly sub: string; readonly email: string; readonly name: string; readonly inviteToken?: string },
): Promise<{
  readonly agent: ReturnType<typeof request.agent>;
  readonly origin: string;
  readonly csrfToken: string;
  readonly participantId: ReturnType<typeof parseParticipantId>;
}> {
  const origin = new URL(baseUrl).origin;
  const agent = request.agent(baseUrl);
  const startRes = await agent
    .post('/api/auth/google/start')
    .set('Origin', origin)
    .set('x-tapjob-requested-with', 'fetch')
    .send({
      returnTo: '/',
      ...(identity.inviteToken !== undefined ? { inviteToken: identity.inviteToken } : {}),
    })
    .expect(200);

  const authUrl = new URL((startRes.body as { authorizationUrl: string }).authorizationUrl, origin);
  const state = authUrl.searchParams.get('state') ?? '';

  const completeRes = await agent
    .post('/api/auth/fake-google/complete')
    .set('Origin', origin)
    .set('X-Tapjob-Requested-With', 'fetch')
    .send({
      state,
      action: 'approve',
      googleSub: identity.sub,
      email: identity.email,
      displayName: identity.name,
    })
    .expect(200);

  const parsedCb = new URL((completeRes.body as { callbackUrl: string }).callbackUrl, origin);
  await agent.get(`${parsedCb.pathname}${parsedCb.search}`).redirects(0).expect(303);

  const sessionRes = await agent.get('/api/auth/session').expect(200);
  const body = sessionRes.body as {
    authenticated: true;
    csrfToken: string;
    participant: { participantId: string };
  };
  return {
    agent,
    origin,
    csrfToken: body.csrfToken,
    participantId: parseParticipantId(body.participant.participantId),
  };
}

describe('Dashboard API with real Slice 3 WebSessionGuard, CSRF, no-store, and owner isolation', () => {
  it('enforces real verified sessions, no-store headers, CSRF on writes, and strict owner isolation without fixture fallback', async () => {
    const app = await createApp({
      dbPath: ':memory:',
      quiet: true,
      identity: {
        providerMode: 'fake',
        operatorBootstrap: {
          googleSub: 'fake-sub-op-dash',
          email: 'dana.dash@example.com',
          displayName: 'Dana Whitfield',
        },
      },
    });
    await app.listen(0, '127.0.0.1');
    const baseUrl = await app.getUrl();

    try {
      const records = app.get(RecordsService);

      // 1. Unauthenticated requests fail closed with 401
      await request(baseUrl).get('/api/dashboard').expect(401);

      // 2. Operator signs in via real Slice 3 flow (no dashboard fixture fallback)
      const operator = await signInWithFakeGoogle(baseUrl, {
        sub: 'fake-sub-op-dash',
        email: 'dana.dash@example.com',
        name: 'Dana Whitfield',
      });

      // Seed one paused ChatGPT record owned by operator
      const lead = records.saveLead({
        participantId: operator.participantId,
        postingId: parsePostingId('post_real_session_1'),
        postingVersion: 'v1',
        title: 'Grocery Clerk',
        employer: 'Riverbend Community Co-op',
        status: 'ready',
        source: 'controlled-fixture',
        operationKey: parseOperationKey('op_rs_save'),
      });
      const filling = records.transitionRecord({
        participantId: operator.participantId,
        recordId: lead.record.id,
        expectedRevision: 1,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: parseOperationKey('op_rs_start'),
      });
      const paused = records.transitionRecord({
        participantId: operator.participantId,
        recordId: lead.record.id,
        expectedRevision: filling.record.revision,
        eventType: 'attempt_paused',
        toStatus: 'needs_you',
        operationKey: parseOperationKey('op_rs_pause'),
        metadata: { whereToContinue: 'chatgpt', detail: 'Sign in on employer site.' },
      });

      // Reads succeed with verified session and Cache-Control: no-store
      const overviewRes = await operator.agent.get('/api/dashboard').expect(200);
      expect(overviewRes.headers['cache-control']).toBe('no-store');
      const overview = parseDashboardOverviewResponse(overviewRes.body);
      expect(overview.participant.id).toBe(operator.participantId);
      expect(overview.needsYou).toHaveLength(1);

      const detailRes = await operator.agent
        .get(`/api/dashboard/applications/${lead.record.id}`)
        .expect(200);
      expect(detailRes.headers['cache-control']).toBe('no-store');

      // Missing CSRF token on write is denied with 403 Forbidden
      await operator.agent
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .set('Origin', operator.origin)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_rs_no_csrf',
          resolution: 'continue_in_chatgpt',
        })
        .expect(403);

      // Invite and sign in a second participant via HTTP admin API to prove owner isolation
      const inviteRes = await operator.agent
        .post('/api/admin/invitations')
        .set('Origin', operator.origin)
        .set(CSRF_HEADER_NAME, operator.csrfToken)
        .send({ label: 'Second User' })
        .expect(201);
      const inviteBody = inviteRes.body as { invitePath: string };
      const inviteToken = inviteBody.invitePath.replace('/invite/', '');
      const secondUser = await signInWithFakeGoogle(baseUrl, {
        sub: 'fake-sub-second-user',
        email: 'second.user@example.com',
        name: 'Second User',
        inviteToken,
      });

      const secondOverviewRes = await secondUser.agent.get('/api/dashboard').expect(200);
      expect(parseDashboardOverviewResponse(secondOverviewRes.body).counts.total).toBe(0);

      // Second user cannot read or mutate operator's record (404)
      await secondUser.agent
        .get(`/api/dashboard/applications/${lead.record.id}`)
        .expect(404);
      await secondUser.agent
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .set('Origin', secondUser.origin)
        .set(CSRF_HEADER_NAME, secondUser.csrfToken)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_rs_cross_owner',
          resolution: 'continue_in_chatgpt',
        })
        .expect(404);

      // Valid CSRF header on operator's write succeeds with no-store
      const resolveRes = await operator.agent
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .set('Origin', operator.origin)
        .set(CSRF_HEADER_NAME, operator.csrfToken)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_rs_with_csrf',
          resolution: 'continue_in_chatgpt',
        })
        .expect(200);
      expect(resolveRes.headers['cache-control']).toBe('no-store');
      expect(parseResolveNeedsYouResponse(resolveRes.body).record.status).toBe('filling');
    } finally {
      await app.close();
    }
  });
});

describe('Dashboard API fail-closed defaults and fixture guards', () => {
  it('denies all private dashboard reads and mutations by default without a session', async () => {
    const app = await createApp({ dbPath: ':memory:', quiet: true });
    await app.init();
    try {
      await request(app.getHttpServer()).get('/api/dashboard').expect(401);
      await request(app.getHttpServer()).get('/api/dashboard/applications').expect(401);
      await request(app.getHttpServer())
        .get('/api/dashboard/applications/rec_any_123')
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/dashboard/needs-you/rec_any_123/resolve')
        .send({
          expectedRevision: 1,
          operationKey: 'op_unauth_1',
          resolution: 'return_to_openings',
        })
        .expect(401);
    } finally {
      await app.close();
    }
  });

  it('never enables synthetic fixture mode when NODE_ENV is production', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(isSyntheticFixtureModeEnabled({ enabled: true })).toBe(false);
    } finally {
      if (previous === undefined) {
        delete process.env.NODE_ENV;
      } else {
        process.env.NODE_ENV = previous;
      }
    }
  });
});

describe('Dashboard API (Slice 4) with explicit non-production synthetic fixture', () => {
  let app: NestExpressApplication;
  let records: RecordsService;

  beforeEach(async () => {
    app = await createApp({
      dbPath: ':memory:',
      quiet: true,
      syntheticFixture: { enabled: true, seed: false },
      answerHandler: null,
    });
    await app.init();
    records = app.get(RecordsService);
  });

  afterEach(async () => {
    await app.close();
  });

  it('returns an actionable empty state when the participant has no records', async () => {
    const overviewRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
    const overview = parseDashboardOverviewResponse(overviewRes.body);

    expect(overview.participant.id).toBe(DEFAULT_FIXTURE_PARTICIPANT_ID);
    expect(overview.counts.total).toBe(0);
    expect(overview.summary.openingsSaved).toBe(0);
    expect(overview.summary.inProgress).toBe(0);
    expect(overview.summary.simulated).toBe(0);
    expect(overview.summary.needsYou).toBe(0);
    expect(overview.needsYou).toEqual([]);
    expect(overview.recentActivity).toEqual([]);
    expect(overview.lastCheckedAt).toBeNull();
    expect(overview.oldestCheckedAt).toBeNull();
    expect(overview.staleCount).toBe(0);
    expect(overview.isStale).toBe(false);

    const appsRes = await request(app.getHttpServer())
      .get('/api/dashboard/applications')
      .expect(200);
    const apps = parseApplicationsListResponse(appsRes.body);
    expect(apps.applications).toEqual([]);
    expect(apps.needsYouCount).toBe(0);
    expect(apps.staleCount).toBe(0);
  });

  it('keeps participant data isolated and surfaces record-level overdue state even when another record is fresh', async () => {
    const ownerId = DEFAULT_FIXTURE_PARTICIPANT_ID;
    const otherId = parseParticipantId('part_other_isolated');
    const staleTimestamp = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();
    const freshTimestamp = new Date(Date.now() - 30 * 60 * 1000).toISOString();

    const otherLead = records.saveLead({
      participantId: otherId,
      postingId: parsePostingId('post_other_1'),
      postingVersion: 'v1',
      title: 'Private Role',
      employer: 'Other Employer',
      status: 'ready',
      source: 'fixture',
      operationKey: parseOperationKey('op_other_1'),
    });

    // Fresh active opening
    records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_fresh_1'),
      postingVersion: 'v1',
      title: 'Fresh Opening',
      employer: 'Fresh Market',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_fresh_save'),
      lastCheckedAt: freshTimestamp,
    });

    // Stale active application (needs_you) — must surface in actionable stale rollup
    const staleActive = records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_stale_active'),
      postingVersion: 'v1',
      title: 'Night Stock Clerk',
      employer: 'Cedar Foods',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_stale_active_save'),
      lastCheckedAt: staleTimestamp,
    });
    records.transitionRecord({
      participantId: ownerId,
      recordId: staleActive.record.id,
      expectedRevision: 1,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_stale_active_start'),
    });

    // Terminal simulated application with an old check timestamp — excluded from actionable stale rollup
    const simLead = records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_sim_1'),
      postingVersion: 'v1',
      title: 'Stockroom Associate',
      employer: 'Halden Home Goods',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_sim_save'),
      lastCheckedAt: staleTimestamp,
    });
    const simFilling = records.transitionRecord({
      participantId: ownerId,
      recordId: simLead.record.id,
      expectedRevision: simLead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_sim_start'),
    });
    const simReview = records.transitionRecord({
      participantId: ownerId,
      recordId: simLead.record.id,
      expectedRevision: simFilling.record.revision,
      eventType: 'review_ready',
      toStatus: 'ready_for_review',
      operationKey: parseOperationKey('op_sim_review'),
    });
    const simDone = records.transitionRecord({
      participantId: ownerId,
      recordId: simLead.record.id,
      expectedRevision: simReview.record.revision,
      eventType: 'simulation_completed',
      toStatus: 'simulated',
      operationKey: parseOperationKey('op_sim_done'),
      metadata: { mode: 'explicit_simulation' },
    });
    records.transitionRecord({
      participantId: ownerId,
      recordId: simLead.record.id,
      expectedRevision: simDone.record.revision,
      eventType: 'receipt_recorded',
      toStatus: 'simulated',
      operationKey: parseOperationKey('op_sim_receipt'),
      dedupeKey: 'receipt:confirmation_email',
      metadata: { receiptKind: 'confirmation_email' },
    });

    const overviewRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
    const overview = parseDashboardOverviewResponse(overviewRes.body);
    expect(overview.counts.total).toBe(3);
    expect(overview.counts.simulated).toBe(1);
    expect(overview.summary.simulated).toBe(1);
    expect(overview.summary.receiptsTracked).toBe(1);
    // Mixed-data stale summary counts only the 1 stale active record, excluding terminal simulated record
    expect(overview.isStale).toBe(true);
    expect(overview.staleCount).toBe(1);
    expect(overview.oldestCheckedAt).toBe(staleTimestamp);

    const appsRes = await request(app.getHttpServer())
      .get('/api/dashboard/applications')
      .expect(200);
    const apps = parseApplicationsListResponse(appsRes.body);
    expect(apps.staleCount).toBe(1);
    expect(apps.isStale).toBe(true);
    expect(apps.applications.find((a) => a.recordId === staleActive.record.id)?.isStale).toBe(true);
    expect(apps.applications.find((a) => a.recordId === simLead.record.id)?.isStale).toBe(false);

    const detailRes = await request(app.getHttpServer())
      .get(`/api/dashboard/applications/${simLead.record.id}`)
      .expect(200);
    const detail = parseApplicationDetailResponse(detailRes.body);
    expect(detail.record.id).toBe(simLead.record.id);
    expect(detail.record.isSimulated).toBe(true);
    expect(detail.record.revision).toBe(5);
    expect(detail.receiptCount).toBe(1);
    expect(detail.isStale).toBe(false);
    expect(detail.timeline).toHaveLength(5);
    expect(detail.timeline[4]?.receiptKind).toBe('confirmation_email');

    // Cross-participant read returns 404
    await request(app.getHttpServer())
      .get(`/api/dashboard/applications/${otherLead.record.id}`)
      .expect(404);
  });

  it('refuses inline answer transition without an answer handler and enforces step-matching on ChatGPT handoff with safe replay', async () => {
    const ownerId = DEFAULT_FIXTURE_PARTICIPANT_ID;

    // 1. Paused question record (no Slice 8 answer handler registered)
    const kettle = records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_kettle_1'),
      postingVersion: 'v1',
      title: 'Warehouse Associate',
      employer: 'Kettle River Beverage',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_k_save'),
    });
    const kettleFilling = records.transitionRecord({
      participantId: ownerId,
      recordId: kettle.record.id,
      expectedRevision: kettle.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_k_start'),
    });
    const kettlePaused = records.transitionRecord({
      participantId: ownerId,
      recordId: kettle.record.id,
      expectedRevision: kettleFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_k_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'Can you lift 50 pounds repeatedly?',
      },
    });

    // 2. ChatGPT-paused record (no pending question)
    const riverbend = records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_riverbend_1'),
      postingVersion: 'v1',
      title: 'Grocery Clerk',
      employer: 'Riverbend Community Co-op',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_r_save'),
    });
    const riverbendFilling = records.transitionRecord({
      participantId: ownerId,
      recordId: riverbend.record.id,
      expectedRevision: riverbend.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_r_start'),
    });
    const riverbendPaused = records.transitionRecord({
      participantId: ownerId,
      recordId: riverbend.record.id,
      expectedRevision: riverbendFilling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_r_pause'),
      metadata: {
        whereToContinue: 'chatgpt',
        detail: 'Their site needs you to sign in.',
      },
    });

    const beforeRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
    const before = parseDashboardOverviewResponse(beforeRes.body);
    const kettleItem = before.needsYou.find((i) => i.recordId === kettle.record.id);
    expect(kettleItem?.canResolveInline).toBe(false);
    expect(kettleItem?.inlineUnavailableReason).toContain('Inline answer saving');

    // Attempting answer_provided without answer handler is rejected (409) and leaves record waiting
    await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${kettle.record.id}/resolve`)
      .send({
        expectedRevision: kettlePaused.record.revision,
        operationKey: 'op_k_answer_blocked',
        resolution: 'answer_provided',
        answerText: 'Yes, I can lift 50 pounds.',
      })
      .expect(409);

    // Attempting continue_in_chatgpt on a question step is also rejected (409)
    await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${kettle.record.id}/resolve`)
      .send({
        expectedRevision: kettlePaused.record.revision,
        operationKey: 'op_k_wrong_step',
        resolution: 'continue_in_chatgpt',
      })
      .expect(409);

    expect(records.getRecordById(ownerId, kettle.record.id)?.status).toBe('needs_you');

    // Valid ChatGPT handoff resolution transitions needs_you -> filling and replays safely
    const resolveRes = await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${riverbend.record.id}/resolve`)
      .send({
        expectedRevision: riverbendPaused.record.revision,
        operationKey: 'op_r_resolve_1',
        resolution: 'continue_in_chatgpt',
      })
      .expect(200);
    const resolved = parseResolveNeedsYouResponse(resolveRes.body);
    expect(resolved.replayed).toBe(false);
    expect(resolved.record.status).toBe('filling');

    const replayRes = await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${riverbend.record.id}/resolve`)
      .send({
        expectedRevision: riverbendPaused.record.revision,
        operationKey: 'op_r_resolve_1',
        resolution: 'continue_in_chatgpt',
      })
      .expect(200);
    const replayed = parseResolveNeedsYouResponse(replayRes.body);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.revision).toBe(resolved.record.revision);
  });

  it('seeds synthetic fixture records idempotently through RecordsService', () => {
    seedSyntheticFixtureRecords(records, DEFAULT_FIXTURE_PARTICIPANT_ID);
    const firstPass = records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID);
    expect(firstPass.length).toBeGreaterThanOrEqual(5);

    seedSyntheticFixtureRecords(records, DEFAULT_FIXTURE_PARTICIPANT_ID);
    const secondPass = records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID);
    expect(secondPass.length).toBe(firstPass.length);
  });
});

describe('Dashboard API with injected Slice 8 answer handler seam', () => {
  it('accepts inline answers only when the registered handler accepts them and replays safely', async () => {
    const received: NeedsYouAnswerSubmission[] = [];
    const app = await createApp({
      dbPath: ':memory:',
      quiet: true,
      syntheticFixture: { enabled: true, seed: false },
      answerHandler: {
        submitAnswer(input) {
          received.push(input);
          if (input.answerText === 'REJECT_ME') {
            return { accepted: false, reason: 'Answer rejected by handler.' };
          }
          return { accepted: true };
        },
      },
    });
    await app.init();
    try {
      const records = app.get(RecordsService);
      const ownerId = DEFAULT_FIXTURE_PARTICIPANT_ID;
      const lead = records.saveLead({
        participantId: ownerId,
        postingId: parsePostingId('post_seam_1'),
        postingVersion: 'v1',
        title: 'Warehouse Associate',
        employer: 'Kettle River Beverage',
        status: 'ready',
        source: 'controlled-fixture',
        operationKey: parseOperationKey('op_seam_save'),
      });
      const filling = records.transitionRecord({
        participantId: ownerId,
        recordId: lead.record.id,
        expectedRevision: lead.record.revision,
        eventType: 'attempt_started',
        toStatus: 'filling',
        operationKey: parseOperationKey('op_seam_start'),
      });
      const paused = records.transitionRecord({
        participantId: ownerId,
        recordId: lead.record.id,
        expectedRevision: filling.record.revision,
        eventType: 'attempt_paused',
        toStatus: 'needs_you',
        operationKey: parseOperationKey('op_seam_pause'),
        metadata: {
          whereToContinue: 'here',
          questionPrompt: 'Can you lift 50 pounds repeatedly?',
        },
      });

      const overviewRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
      const overview = parseDashboardOverviewResponse(overviewRes.body);
      expect(overview.needsYou[0]?.canResolveInline).toBe(true);

      // Handler rejection keeps record waiting in needs_you
      await request(app.getHttpServer())
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_seam_reject',
          resolution: 'answer_provided',
          answerText: 'REJECT_ME',
          saveAnswer: true,
        })
        .expect(400);
      expect(records.getRecordById(ownerId, lead.record.id)?.status).toBe('needs_you');

      // Handler acceptance transitions needs_you -> filling and replays cleanly
      const okRes = await request(app.getHttpServer())
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_seam_ok',
          resolution: 'answer_provided',
          answerText: 'Yes, comfortably.',
          saveAnswer: false,
        })
        .expect(200);
      const resolved = parseResolveNeedsYouResponse(okRes.body);
      expect(resolved.replayed).toBe(false);
      expect(resolved.record.status).toBe('filling');
      expect(received[received.length - 1]?.saveAnswer).toBe(false);

      const replayRes = await request(app.getHttpServer())
        .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
        .send({
          expectedRevision: paused.record.revision,
          operationKey: 'op_seam_ok',
          resolution: 'answer_provided',
          answerText: 'Yes, comfortably.',
          saveAnswer: false,
        })
        .expect(200);
      expect(parseResolveNeedsYouResponse(replayRes.body).replayed).toBe(true);
    } finally {
      await app.close();
    }
  });
});
