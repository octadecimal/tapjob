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
  seedSyntheticFixtureRecords,
} from '../src/dashboard/index.js';
import { RecordsService } from '../src/records/index.js';

describe('Dashboard API (Slice 4)', () => {
  let app: NestExpressApplication;
  let records: RecordsService;

  beforeEach(async () => {
    app = await createApp({ dbPath: ':memory:', quiet: true });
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
    expect(overview.isStale).toBe(false);

    const appsRes = await request(app.getHttpServer())
      .get('/api/dashboard/applications')
      .expect(200);
    const apps = parseApplicationsListResponse(appsRes.body);
    expect(apps.applications).toEqual([]);
    expect(apps.needsYouCount).toBe(0);
  });

  it('keeps participant data isolated and aligns counts, details, receipts, and staleness', async () => {
    const ownerId = DEFAULT_FIXTURE_PARTICIPANT_ID;
    const otherId = parseParticipantId('part_other_isolated');
    const staleTimestamp = new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString();

    // Another participant's record must never leak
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

    // Owner's simulated application with a tracked receipt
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
    expect(overview.counts.total).toBe(1);
    expect(overview.counts.simulated).toBe(1);
    expect(overview.summary.simulated).toBe(1);
    expect(overview.summary.receiptsTracked).toBe(1);
    expect(overview.isStale).toBe(true);

    const detailRes = await request(app.getHttpServer())
      .get(`/api/dashboard/applications/${simLead.record.id}`)
      .expect(200);
    const detail = parseApplicationDetailResponse(detailRes.body);
    expect(detail.record.id).toBe(simLead.record.id);
    expect(detail.record.isSimulated).toBe(true);
    expect(detail.record.revision).toBe(5);
    expect(detail.receiptCount).toBe(1);
    expect(detail.isStale).toBe(true);
    expect(detail.timeline).toHaveLength(5);
    expect(detail.timeline[4]?.receiptKind).toBe('confirmation_email');

    // Cross-participant read returns 404
    await request(app.getHttpServer())
      .get(`/api/dashboard/applications/${otherLead.record.id}`)
      .expect(404);
  });

  it('resolves a Needs You item without erasing history and replays idempotently', async () => {
    const ownerId = DEFAULT_FIXTURE_PARTICIPANT_ID;
    const lead = records.saveLead({
      participantId: ownerId,
      postingId: parsePostingId('post_kettle_1'),
      postingVersion: 'v1',
      title: 'Warehouse Associate',
      employer: 'Kettle River Beverage',
      status: 'ready',
      source: 'controlled-fixture',
      operationKey: parseOperationKey('op_k_save'),
    });
    const filling = records.transitionRecord({
      participantId: ownerId,
      recordId: lead.record.id,
      expectedRevision: lead.record.revision,
      eventType: 'attempt_started',
      toStatus: 'filling',
      operationKey: parseOperationKey('op_k_start'),
    });
    const paused = records.transitionRecord({
      participantId: ownerId,
      recordId: lead.record.id,
      expectedRevision: filling.record.revision,
      eventType: 'attempt_paused',
      toStatus: 'needs_you',
      operationKey: parseOperationKey('op_k_pause'),
      metadata: {
        whereToContinue: 'here',
        questionPrompt: 'Can you lift 50 pounds repeatedly?',
      },
    });

    const beforeRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
    const before = parseDashboardOverviewResponse(beforeRes.body);
    expect(before.needsYou).toHaveLength(1);
    expect(before.needsYou[0]?.questionPrompt).toBe('Can you lift 50 pounds repeatedly?');

    // Invalid empty answer is rejected with 400
    await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
      .send({
        expectedRevision: paused.record.revision,
        operationKey: 'op_k_resolve_bad',
        resolution: 'answer_provided',
        answerText: '   ',
      })
      .expect(400);

    // Valid resolution transitions needs_you -> filling
    const resolveRes = await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
      .send({
        expectedRevision: paused.record.revision,
        operationKey: 'op_k_resolve_1',
        resolution: 'answer_provided',
        answerText: 'Yes, I can lift 50 pounds.',
        saveAnswer: false,
      })
      .expect(200);
    const resolved = parseResolveNeedsYouResponse(resolveRes.body);
    expect(resolved.replayed).toBe(false);
    expect(resolved.record.status).toBe('filling');
    expect(resolved.record.revision).toBe(paused.record.revision + 1);

    // Replaying the same operationKey is idempotent
    const replayRes = await request(app.getHttpServer())
      .post(`/api/dashboard/needs-you/${lead.record.id}/resolve`)
      .send({
        expectedRevision: paused.record.revision,
        operationKey: 'op_k_resolve_1',
        resolution: 'answer_provided',
        answerText: 'Yes, I can lift 50 pounds.',
        saveAnswer: false,
      })
      .expect(200);
    const replayed = parseResolveNeedsYouResponse(replayRes.body);
    expect(replayed.replayed).toBe(true);
    expect(replayed.record.revision).toBe(resolved.record.revision);

    // Action is cleared from Needs You, and full history is preserved
    const afterRes = await request(app.getHttpServer()).get('/api/dashboard').expect(200);
    const after = parseDashboardOverviewResponse(afterRes.body);
    expect(after.needsYou).toHaveLength(0);
    expect(after.summary.inProgress).toBe(1);

    const detailRes = await request(app.getHttpServer())
      .get(`/api/dashboard/applications/${lead.record.id}`)
      .expect(200);
    const detail = parseApplicationDetailResponse(detailRes.body);
    expect(detail.timeline.map((t) => t.event.eventType)).toEqual([
      'lead_saved',
      'attempt_started',
      'attempt_paused',
      'attempt_resumed',
    ]);
  });

  it('seeds synthetic fixture records idempotently through RecordsService', () => {
    seedSyntheticFixtureRecords(records, DEFAULT_FIXTURE_PARTICIPANT_ID);
    const firstPass = records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID);
    expect(firstPass.length).toBeGreaterThanOrEqual(5);

    // Calling again does not duplicate records
    seedSyntheticFixtureRecords(records, DEFAULT_FIXTURE_PARTICIPANT_ID);
    const secondPass = records.listRecords(DEFAULT_FIXTURE_PARTICIPANT_ID);
    expect(secondPass.length).toBe(firstPass.length);
  });
});
